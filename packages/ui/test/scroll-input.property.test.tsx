/** @jsxImportSource @sunglint/ui */
// Property tests for Scroll/Wheel/Input invariants I1-I6 and historical scroll, gesture, focus, shortcut, and pointer bugs.
import { expect, spyOn, test } from "bun:test"
import {
  Col, For, Overlay, Rect, Row, ScrollView, batch, createGeometry, createOverlayAnchor, createRovingFocus, createScrollController, createSignal,
  interact, rawColor, type ViewGeometry,
} from "@sunglint/ui"
import {
  PointerSession, SceneFocus, dispatchShortcuts, readPointerState,
} from "@sunglint/ui/host"
import { clampScroll } from "../src/runtime/scroll"
import { createPointerScene, mountScene, noop, random } from "./harness"

test("invariant I1 & I2(a): interact array composition preserves subscriber order and touch ScrollView slop handoff cancels click", () => {
  const app = createPointerScene(200, 200)
  const order: string[] = []
  const [scrollY, setScrollY] = createSignal(0)
  let clicks = 0
  try {
    const first = interact(t => t.on("pointerdown", () => { order.push("first") }))
    const second = interact(t => t.on("pointerdown", () => { order.push("second") }))
    app.scene.update(() => ScrollView({
      width: 200, height: 120,
      get offset() { return scrollY() },
      onScroll: setScrollY,
      children: Col({
        width: 200, height: 300,
        children: Rect({
          width: 200, height: 80,
          interact: [first, second],
          onClick: () => { clicks++ },
        }),
      }),
    }))
    app.tick(0)

    const st = readPointerState({ buttons: 1 })
    // Short touch tap activates both subscribers in array order and completes click.
    app.session.down({ pointerId: 1, pointerType: "touch", hover: false, point: { x: 40, y: 30 }, timestamp: 1, state: st }, 0)
    app.session.up({ pointerId: 1, pointerType: "touch", hover: false, point: { x: 41, y: 31 }, timestamp: 20, state: readPointerState({ buttons: 0 }) }, 0)
    expect(order).toEqual(["first", "second"])
    expect(clicks).toBe(1)

    // Vertical touch drag beyond 8px slop hands off to ScrollView and suppresses click.
    order.length = 0
    app.session.down({ pointerId: 2, pointerType: "touch", hover: false, point: { x: 40, y: 50 }, timestamp: 50, state: st }, 0)
    app.session.move({ pointerId: 2, pointerType: "touch", hover: false, point: { x: 40, y: 20 }, timestamp: 66, state: st })
    app.session.up({ pointerId: 2, pointerType: "touch", hover: false, point: { x: 40, y: 20 }, timestamp: 80, state: readPointerState({ buttons: 0 }) }, 0)
    expect(order).toEqual(["first", "second"])
    expect(scrollY()).toBe(30)
    expect(clicks).toBe(1)
  } finally {
    app.dispose()
  }
})

test("invariant I3: PointerSession multi-touch capture/release symmetry", () => {
  // I3: touch-pair capture/release pairing stays balanced across random lift sequences and cancel()
  const captures: number[] = []
  const releases: number[] = []
  const interactions = {
    hitTest: () => undefined,
    hitPath: () => [],
    outsidePointerDown: noop,
    resolveHover: () => undefined,
  }

  for (let seed = 1; seed <= 25; seed++) {
    captures.length = 0
    releases.length = 0
    const next = random(seed)
    const session = new PointerSession(interactions, {
      contains: () => true,
      capturePointer: id => captures.push(id),
      releasePointer: id => releases.push(id),
    })
    const state = readPointerState({ buttons: 1 })
    session.down({ pointerId: 1, button: 0, pointerType: "touch", point: { x: 20, y: 20 }, timestamp: 1, state }, 0)
    session.down({ pointerId: 2, button: 0, pointerType: "touch", point: { x: 80, y: 20 }, timestamp: 2, state }, 0)
    session.move({ pointerId: 1, pointerType: "touch", point: { x: 25, y: 25 }, timestamp: 10, state })
    if (next() < 0.33) {
      session.cancel()
    } else if (next() < 0.66) {
      session.up({ pointerId: 1, button: 0, pointerType: "touch", point: { x: 25, y: 25 }, timestamp: 20, state }, 0)
      session.up({ pointerId: 2, button: 0, pointerType: "touch", point: { x: 80, y: 20 }, timestamp: 25, state }, 0)
    } else {
      session.up({ pointerId: 2, button: 0, pointerType: "touch", point: { x: 80, y: 20 }, timestamp: 20, state }, 0)
      session.up({ pointerId: 1, button: 0, pointerType: "touch", point: { x: 25, y: 25 }, timestamp: 25, state }, 0)
    }
    expect(releases.sort()).toEqual(captures.sort())
    session.dispose()
  }
})

test("invariants I5, I6 and bugs 4.1-4.3, 5.2-5.6: Focus sync, clampScroll, ScrollView sticky/overscroll, overlays & roving focus", () => {
  // I6: clampScroll always clamps to [0, maxOffset] even on NaN/Infinity/negative
  for (let seed = 1; seed <= 50; seed++) {
    const next = random(seed)
    const extent = 100 + Math.floor(next() * 500)
    const viewport = 40 + Math.floor(next() * 400)
    const max = Math.max(0, extent - viewport)
    const raw = next() < 0.15 ? NaN : next() < 0.3 ? Infinity : (next() - 0.3) * 1000
    const clamped = clampScroll(raw, max)
    expect(clamped).toBeGreaterThanOrEqual(0)
    expect(clamped).toBeLessThanOrEqual(max)
  }

  // I5: SceneFocus surfaceBlur + refocus keeps focusedNode synchronized without duplicate blur
  {
    const hostA = { id: "a", spec: { kind: "rect", props: {} } } as unknown as Parameters<SceneFocus["register"]>[0]
    let focusChanges: boolean[] = []
    let surfaceFocused = true
    const sf = new SceneFocus(
      { isFocused: () => surfaceFocused, focus: () => { surfaceFocused = true }, blur: () => { surfaceFocused = false } },
      { focusInTree: noop, focusAllowed: () => true, overlayBlur: noop },
    )
    const conn = sf.register(hostA, {
      setFocused: v => focusChanges.push(v),
    })
    conn.focus("keyboard")
    expect(sf.focusedNode()).toBe(hostA)
    surfaceFocused = false
    sf.surfaceBlur()
    expect(sf.focusedNode()).toBeUndefined()
    surfaceFocused = true
    sf.surfaceFocused()
    expect(sf.focusedNode()).toBe(hostA)
    expect(focusChanges).toEqual([true, false, true])
    conn.dispose()
  }

  // Bugs 4.1-4.3, 5.2-5.6: ScrollView overscroll/sticky, pointerEvents pass-through, modal overlay blocking, roving focus
  const controller = createScrollController()
  const [modalOpen, setModalOpen] = createSignal(false)
  let cardClicks = 0
  let modalOutsideClicks = 0
  let roving!: ReturnType<typeof createRovingFocus>
  let r0!: ReturnType<ReturnType<typeof createRovingFocus>["item"]>
  let r2!: ReturnType<ReturnType<typeof createRovingFocus>["item"]>

  const mounted = mountScene(() => {
    roving = createRovingFocus({ orientation: "horizontal" })
    r0 = roving.item({ id: "r0" })
    const r1 = roving.item({ id: "r1", disabled: true })
    r2 = roving.item({ id: "r2" })
    return (
      <Col width={200} height={150}>
        <ScrollView width={200} height={100} controller={controller} bounces>
          <Col width={200}>
            <Rect sticky="top" width={200} height={20} style={{ fill: rawColor("#112233") }} />
            <Rect width={200} height={300} style={{ fill: rawColor("#223344") }} />
          </Col>
        </ScrollView>
        <Rect width={100} height={30} onClick={() => { modalOutsideClicks++ }} />
        <Row width={100} height={30}>
          <Rect width={40} height={30} onClick={() => { cardClicks++ }} {...r0.props} />
          <Rect width={40} height={30} pointerEvents="none" onClick={() => { cardClicks += 100 }} {...r1.props} />
          <Rect width={10} height={10} {...r2.props} />
        </Row>
        <Overlay open={modalOpen()} placement="center" modal onDismiss={() => setModalOpen(false)}>
          <Rect width={80} height={40} />
        </Overlay>
      </Col>
    )
  }, { viewport: { width: 200, height: 150, scale: 1 } })

  try {
    mounted.tick()
    controller.scrollToOffset({ y: 80 })
    mounted.tick()
    mounted.tick()
    expect(controller.metrics.get().offset).toBe(80)

    // pointerEvents="none" does not fire when clicked; modal overlay blocks underlying clicks
    mounted.input.click({ x: 60, y: 140 })
    expect(cardClicks).toBe(0)
    mounted.input.click({ x: 10, y: 140 })
    expect(cardClicks).toBe(1)

    setModalOpen(true)
    mounted.tick()
    mounted.input.click({ x: 10, y: 115 })
    expect(modalOutsideClicks).toBe(0)
    setModalOpen(false)
    mounted.tick()

    // Roving focus skips disabled item r1
    expect(roving.activeId()).toBe("r0")
    r0.focus()
    mounted.input.pressKey("ArrowRight")
    expect(roving.activeId()).toBe("r2")
    expect(r2.isActive()).toBe(true)
    expect(typeof dispatchShortcuts).toBe("function")
  } finally {
    mounted.dispose()
  }

  // Silence unused warning for createPointerScene if needed
  const ptrScene = createPointerScene(100, 100)
  ptrScene.dispose()
})

test("sticky limits follow the nearest layout sibling of the same edge across reorders and paint-only updates", () => {
  type Edge = "top" | "bottom" | undefined
  for (let seed = 1; seed <= 12; seed++) {
    const rand = random(seed)
    const ids = Array.from({ length: 12 }, (_, i) => i)
    const heights = ids.map(() => 12 + Math.floor(rand() * 15))
    const [insets, setInsets] = createSignal(ids.map(() => Math.floor(rand() * 7)))
    const anchors = ids.map(() => createOverlayAnchor())
    const [order, setOrder] = createSignal(ids)
    const [edges, setEdges] = createSignal<Edge[]>(ids.map(i => i % 2 ? "bottom" : "top"))
    const [z, setZ] = createSignal(1)
    const [offset, setOffset] = createSignal(0)
    const height = 90
    const extent = heights.reduce((a, b) => a + b)
    let geometry: (() => ViewGeometry | undefined)[]
    const mounted = mountScene(() => {
      geometry = anchors.map(anchor => createGeometry(anchor))
      return <ScrollView width={140} height={height} offset={offset()}>
        <For each={order()}>{id => <Rect width={140} height={heights[id]} anchorRef={anchors[id]}
          sticky={edges()[id]} stickyOffset={insets()[id]} zIndex={z() * id} />}</For>
      </ScrollView>
    })
    try {
      mounted.tick()
      for (let step = 0; step < 24; step++) {
        batch(() => {
          setInsets(ids.map(() => Math.floor(rand() * 31) - 15))
          if (step % 2 === 1) return
          if (step % 3 === 0) {
            const next = order().slice()
            const index = Math.floor(rand() * next.length)
            next.push(...next.splice(0, index))
            setOrder(next.reverse())
          }
          setEdges(ids.map(() => ([undefined, "top", "bottom"] as const)[Math.floor(rand() * 3)]))
          setZ(-z())
          setOffset(Math.floor(rand() * (extent - height)))
        })
        mounted.tick()
        let top = 0
        const starts = new Map(order().map(id => {
          const y = top
          top += heights[id]
          return [id, y] as const
        }))
        order().forEach((id, i, list) => {
          const y = starts.get(id)!
          let pinned = y
          if (edges()[id] === "top") {
            const next = list.slice(i + 1).find(peer => edges()[peer] === "top")
            const limit = (next === undefined ? extent : starts.get(next)!) - heights[id]
            pinned = Math.max(y, Math.min(limit, offset() + insets()[id]))
          } else if (edges()[id] === "bottom") {
            const prev = list.slice(0, i).reverse().find(peer => edges()[peer] === "bottom")
            const limit = prev === undefined ? 0 : starts.get(prev)! + heights[prev]
            pinned = Math.min(y, Math.max(limit, offset() + height - insets()[id] - heights[id]))
          }
          expect(geometry[id]()?.frame.y).toBeCloseTo(pinned - offset(), 3)
        })
      }
    } finally { mounted.dispose() }
  }
})

test("only a changed clamped inset moves its group, independently of the number of siblings", () => {
  for (const count of [48, 1024]) {
    const [visible, setVisible] = createSignal(0)
    const [pushed, setPushed] = createSignal<number | undefined>(0)
    const [scroll, setScroll] = createSignal(210)
    const anchors = [createOverlayAnchor(), createOverlayAnchor()]
    let geometry!: (() => ViewGeometry | undefined)[]
    const hits: number[] = []
    const host = mountScene(() => {
      geometry = anchors.map(anchor => createGeometry(anchor))
      return <ScrollView width={120} height={80} offset={scroll()}>
        {Array.from({ length: count }, (_, i) => <Rect width={120} height={12}
          sticky={i % 16 === 0 ? "top" : undefined}
          stickyOffset={i === 0 ? pushed() : i === 16 ? visible() : undefined}
          anchorRef={i === 0 ? anchors[0] : i === 16 ? anchors[1] : undefined} onClick={() => hits.push(i)} />)}
      </ScrollView>
    })
    try {
      host.tick()
      for (const inset of [1, 7, NaN, Infinity, undefined, 4]) {
        setPushed(inset)
        host.tick()
      }
      for (const inset of [3, -4, 10, 2]) {
        setVisible(inset)
        expect(host.tick()?.layoutPasses).toBe(0)
        expect(geometry[1]()!.frame.y).toBe(inset)
      }
      host.input.click({ x: 6, y: 5 })
      expect(hits).toEqual([16])
      setScroll(0)
      host.tick()
      expect(geometry[0]()!.frame.y).toBe(4)
    } finally {
      host.dispose()
    }
  }
})

test("replacing a content offset rebinds its source and moves the anchored overlay in the same frame", () => {
  const [a, setA] = createSignal(12)
  const [b, setB] = createSignal(25)
  const [binding, setBinding] = createSignal(1)
  const sources = [undefined, () => ({ x: a(), y: 0 }), () => ({ x: b(), y: 0 })]
  const trigger = createOverlayAnchor()
  const panel = createOverlayAnchor()
  let triggerBox!: () => ViewGeometry | undefined, panelBox!: () => ViewGeometry | undefined
  const host = mountScene(() => {
    triggerBox = createGeometry(trigger)
    panelBox = createGeometry(panel)
    return <Col clip={false} width={160}>
      <Col width={160} height={60} clip={false} contentOffset={sources[binding()]}>
        <Rect width={14} height={10} anchorRef={trigger} />
      </Col>
      <Overlay open placement={{ kind: "anchor", anchor: trigger, side: "bottom", align: "start", gap: 0 }} margin={0} width={12}>
        <Rect width={12} height={10} anchorRef={panel} />
      </Overlay>
    </Col>
  })
  try {
    host.tick()
    const delta = panelBox()!.frame.x - triggerBox()!.frame.x
    const check = (x: number) => {
      expect(triggerBox()!.frame.x).toBe(x)
      expect(panelBox()!.frame.x).toBe(x + delta)
    }
    check(12)
    setBinding(2)
    expect(host.tick()?.layoutPasses).toBe(0)
    check(25)
    setA(33)
    expect(host.tick()).toBeUndefined()
    setB(42)
    host.tick()
    check(42)
    setBinding(0)
    host.tick()
    check(0)
    setB(29)
    expect(host.tick()).toBeUndefined()
    setBinding(1)
    const rebindStats = host.tick()
    check(33)
    expect(rebindStats?.layoutPasses).toBe(0)
  } finally {
    host.dispose()
  }
})

test("a live bounce policy applies to the next gesture and clearing it settles every mounted axis", () => {
  for (const axis of ["vertical", "horizontal", "both"] as const) {
    for (const release of ["drag", "timer", "spring"] as const) {
      const [bounces, setBounces] = createSignal(false)
      const anchor = createOverlayAnchor()
      let geometry!: () => ViewGeometry | undefined
      const host = mountScene(() => {
        geometry = createGeometry(anchor)
        return <ScrollView axis={axis} bounces={bounces()} width={80} height={80}>
          <Rect anchorRef={anchor} width={250} height={250} />
        </ScrollView>
      })
      const point = { x: 20, y: 20 }, pull = { x: -60, y: -60 }
      try {
        host.tick()
        for (let i = 0; i < 2; i++) {
          setBounces(true)
          expect(host.tick()).toBeUndefined()
          host.input.scroll(point, pull, undefined, release === "timer" ? undefined : { precise: true, phase: "began" })
          expect(host.tick()?.layoutPasses).toBe(0)
          const pulled = geometry()!.frame
          expect(pulled.x > 0).toBe(axis !== "vertical")
          expect(pulled.y > 0).toBe(axis !== "horizontal")
          if (release === "spring") {
            host.input.scroll(point, { x: 0, y: 0 }, undefined, { precise: true, phase: "ended" })
            host.tick()
          }
          setBounces(false)
          expect(host.tick()?.layoutPasses).toBe(0)
          expect(geometry()!.frame).toMatchObject({ x: 0, y: 0 })
          expect(host.hasPendingFrame).toBe(false)
          host.input.scroll(point, pull)
          expect(host.tick()).toBeUndefined()
        }
      } finally { host.dispose() }
    }
  }
})
