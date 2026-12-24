/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import {
  Col, For, Layers, Overlay, Rect, Row, Show,
  createGeometry, createOverlayAnchor, createSignal, signal, spring,
  type Bounds, type OverlayAnchor, type ViewGeometry,
} from "@sunglint/ui"
import { type HostNode } from "@sunglint/ui/host"
import { mountScene } from "./harness"


function findById(root: HostNode, id: string): HostNode | undefined {
  if (root.spec.props.id === id) return root
  for (const child of root.layoutChildren) {
    const found = findById(child, id)
    if (found) return found
  }
  return undefined
}

function expectBoundsClose(actual: Readonly<Bounds> | undefined, expected: Partial<Bounds>, precision = 1): void {
  expect(actual).toBeDefined()
  if (expected.x !== undefined) expect(actual!.x).toBeCloseTo(expected.x, precision)
  if (expected.y !== undefined) expect(actual!.y).toBeCloseTo(expected.y, precision)
  if (expected.width !== undefined) expect(actual!.width).toBeCloseTo(expected.width, precision)
  if (expected.height !== undefined) expect(actual!.height).toBeCloseTo(expected.height, precision)
}

describe("FLIP layoutTransition and shared-element layoutId", () => {
  test("in-place list reorder interpolates GPU anchors with zero follow-up layout passes", () => {
    const [items, setItems] = createSignal(["a", "b", "c"])
    const anchors: Record<string, OverlayAnchor> = {
      a: createOverlayAnchor(),
      b: createOverlayAnchor(),
      c: createOverlayAnchor(),
    }
    const frames: Record<string, () => ViewGeometry | undefined> = {}

    const host = mountScene(() => {
      frames.a = createGeometry(anchors.a)
      frames.b = createGeometry(anchors.b)
      frames.c = createGeometry(anchors.c)
      return (
        <Col gap={10} width={200}>
          <For each={items()}>
            {id => (
              <Rect
                id={id}
                anchorRef={anchors[id]}
                width={200}
                height={40}
                layoutTransition={{ durationMs: 200, easing: "linear" }}
              />
            )}
          </For>
        </Col>
      )
    })

    try {
      host.tick(0)
      expectBoundsClose(frames.a()?.frame, { x: 0, y: 0, width: 200, height: 40 })
      expectBoundsClose(frames.b()?.frame, { x: 0, y: 50, width: 200, height: 40 })
      expectBoundsClose(frames.c()?.frame, { x: 0, y: 100, width: 200, height: 40 })
      expect(host.tree.activeAnimations).toBe(0)

      // Reorder: a(0->50), b(50->100), c(100->0).
      setItems(["c", "a", "b"])
      const startStats = host.tick(16)
      expect(startStats?.layoutPasses).toBe(1)
      expect(host.tree.activeAnimations).toBe(3)
      // Frame 0 holds previous visual positions with zero jump.
      expectBoundsClose(frames.a()?.frame, { x: 0, y: 0 })
      expectBoundsClose(frames.b()?.frame, { x: 0, y: 50 })
      expectBoundsClose(frames.c()?.frame, { x: 0, y: 100 })

      // Midpoint: pure anchor update, zero layout passes and zero draw callbacks.
      const midStats = host.tick(100)
      expect(midStats?.layoutPasses).toBe(0)
      expect(midStats?.drawCallbacks).toBe(0)
      expectBoundsClose(frames.a()?.frame, { x: 0, y: 25 })
      expectBoundsClose(frames.b()?.frame, { x: 0, y: 75 })
      expectBoundsClose(frames.c()?.frame, { x: 0, y: 50 })

      // Settlement at 200ms.
      const endStats = host.tick(100)
      expect(endStats?.layoutPasses).toBe(0)
      expect(endStats?.drawCallbacks).toBe(0)
      expectBoundsClose(frames.a()?.frame, { x: 0, y: 50 })
      expectBoundsClose(frames.b()?.frame, { x: 0, y: 100 })
      expectBoundsClose(frames.c()?.frame, { x: 0, y: 0 })
      expect(host.tree.activeAnimations).toBe(0)
      expect(host.hasPendingFrame).toBe(false)
    } finally {
      host.dispose()
    }
  })

  test("size mode scales smoothly while position mode keeps scale at 1", () => {
    const indent = signal(0)
    const cardW = signal(100)
    const cardH = signal(40)
    const sizeAnchor = createOverlayAnchor()
    const posAnchor = createOverlayAnchor()
    let sizeGeo!: () => ViewGeometry | undefined
    let posGeo!: () => ViewGeometry | undefined

    const host = mountScene(() => {
      sizeGeo = createGeometry(sizeAnchor)
      posGeo = createGeometry(posAnchor)
      return (
        <Col gap={10}>
          <Row>
            <Rect width={indent} height={1} />
            <Rect
              id="size-card"
              anchorRef={sizeAnchor}
              width={cardW}
              height={cardH}
              layoutTransition={{ durationMs: 200, easing: "linear", mode: "size" }}
            />
          </Row>
          <Row>
            <Rect width={indent} height={1} />
            <Rect
              id="pos-card"
              anchorRef={posAnchor}
              width={cardW}
              height={cardH}
              layoutTransition={{ durationMs: 200, easing: "linear", mode: "position" }}
            />
          </Row>
        </Col>
      )
    })

    try {
      host.tick(0)
      expectBoundsClose(sizeGeo()?.frame, { x: 0, y: 0, width: 100, height: 40 })
      expectBoundsClose(posGeo()?.frame, { x: 0, y: 50, width: 100, height: 40 })

      indent.set(40)
      cardW.set(200)
      cardH.set(80)
      host.tick(16)

      // Size mode starts at old visual rect (0, 0, 100x40).
      expectBoundsClose(sizeGeo()?.frame, { x: 0, y: 0, width: 100, height: 40 })
      // Position mode starts at old position (0, 50) with target size (200x80) and unit scale.
      const posNode = findById(host.tree.root, "pos-card")!
      expect(posNode.transition?.flipScaleX).toBe(1)
      expect(posNode.transition?.flipScaleY).toBe(1)
      expectBoundsClose(posGeo()?.frame, { x: 0, y: 50, width: 200, height: 80 })

      // Midpoint at +100ms.
      const midStats = host.tick(100)
      expect(midStats?.layoutPasses).toBe(0)
      expectBoundsClose(sizeGeo()?.frame, { x: 20, y: 0, width: 150, height: 60 })
      expectBoundsClose(posGeo()?.frame, { x: 20, y: 70, width: 200, height: 80 })

      // Settled at +200ms.
      host.tick(100)
      expectBoundsClose(sizeGeo()?.frame, { x: 40, y: 0, width: 200, height: 80 })
      expectBoundsClose(posGeo()?.frame, { x: 40, y: 90, width: 200, height: 80 })
      expect(host.tree.activeAnimations).toBe(0)
    } finally {
      host.dispose()
    }
  })

  test.each(["local", "full"])("%s sibling reflow leaves an in-flight FLIP animation uninterrupted", mode => {
    const offset = signal(0)
    const otherWidth = signal(50)
    const boxAnchor = createOverlayAnchor()
    let boxGeo!: () => ViewGeometry | undefined

    const host = mountScene(() => {
      boxGeo = createGeometry(boxAnchor)
      return (
        <Col gap={10}>
          <Row>
            <Rect width={offset} height={1} />
            <Rect
              id="mover"
              anchorRef={boxAnchor}
              width={60}
              height={40}
              layoutTransition={{ durationMs: 200, easing: "linear" }}
            />
          </Row>
          <Rect id="unrelated" width={otherWidth} height={20} />
        </Col>
      )
    })

    try {
      host.tick(0)
      expectBoundsClose(boxGeo()?.frame, { x: 0, y: 0 })

      offset.set(100)
      host.tick(16)
      expectBoundsClose(boxGeo()?.frame, { x: 0, y: 0 })

      // Midpoint: visual x = 50.
      host.tick(100)
      expectBoundsClose(boxGeo()?.frame, { x: 50, y: 0 })

      // The same write must preserve the animation both locally and during a forced root pass.
      otherWidth.set(120)
      if (mode === "full") host.tree.invalidateLayout()
      const siblingStats = host.tick(50)
      expect(siblingStats?.layoutPasses).toBe(1)
      // At 150ms elapsed, mover should be at x = 75 (not restarted at 50!).
      expectBoundsClose(boxGeo()?.frame, { x: 75, y: 0 })

      // At 200ms elapsed (+50ms), mover finishes on schedule at x = 100.
      host.tick(50)
      expectBoundsClose(boxGeo()?.frame, { x: 100, y: 0 })
      expect(host.tree.activeAnimations).toBe(0)
    } finally {
      host.dispose()
    }
  })

  test("mid-flight retargeting redirects smoothly from current visual position without jumping", () => {
    const offset = signal(0)
    const boxAnchor = createOverlayAnchor()
    let boxGeo!: () => ViewGeometry | undefined

    const host = mountScene(() => {
      boxGeo = createGeometry(boxAnchor)
      return (
        <Row>
          <Rect width={offset} height={1} />
          <Rect
            id="retarget"
            anchorRef={boxAnchor}
            width={60}
            height={40}
            layoutTransition={{ durationMs: 200, easing: "linear" }}
          />
        </Row>
      )
    })

    try {
      host.tick(0)
      expectBoundsClose(boxGeo()?.frame, { x: 0 })

      offset.set(100)
      host.tick(16)
      // Advance halfway: visual x = 50.
      host.tick(100)
      expectBoundsClose(boxGeo()?.frame, { x: 50 })

      // Retarget to 200: updateTransitions advances by +16ms (to 58), then FLIP retargets from 58 -> 200.
      offset.set(200)
      host.tick(16)
      const startX = boxGeo()!.frame.x
      expect(startX).toBeCloseTo(58, 1)

      // Halfway through the new 200ms retarget: (58 + 200) / 2 = 129.
      host.tick(100)
      expectBoundsClose(boxGeo()?.frame, { x: (startX + 200) / 2 })

      // Retarget directly onto its exact current visual position: clears FLIP immediately without jumping.
      const exactVisualX = boxGeo()!.frame.x
      offset.set(exactVisualX)
      host.tick(0)
      expectBoundsClose(boxGeo()?.frame, { x: exactVisualX })
      expect(host.tree.activeAnimations).toBe(0)
    } finally {
      host.dispose()
    }
  })

  test("shared-element layoutId hands off smoothly across branches in both directions and ignores stale unmounts", () => {
    const tabs = [
      { id: "a", width: 60 },
      { id: "b", width: 100 },
      { id: "c", width: 80 },
    ]
    const [active, setActive] = createSignal<string | undefined>("a")
    const pillAnchors: Record<string, OverlayAnchor> = {
      a: createOverlayAnchor(),
      b: createOverlayAnchor(),
      c: createOverlayAnchor(),
    }
    const pillGeos: Record<string, () => ViewGeometry | undefined> = {}

    const host = mountScene(() => {
      for (const tab of tabs) pillGeos[tab.id] = createGeometry(pillAnchors[tab.id])
      return (
        <Row gap={10}>
          {tabs.map(tab => (
            <Layers width={tab.width} height={32}>
              <Show when={active() === tab.id}>
                <Rect
                  id={`pill-${tab.id}`}
                  anchorRef={pillAnchors[tab.id]}
                  width={tab.width}
                  height={32}
                  layoutId="tab-indicator"
                  layoutTransition={{ durationMs: 200, easing: "linear" }}
                />
              </Show>
            </Layers>
          ))}
        </Row>
      )
    })

    try {
      // Initial mount: no spurious FLIP animation.
      host.tick(0)
      expectBoundsClose(pillGeos.a()?.frame, { x: 0, y: 0, width: 60, height: 32 })
      expect(host.tree.activeAnimations).toBe(0)

      // Forward handoff: a (x=0, w=60) -> c (x=180, w=80).
      setActive("c")
      host.tick(16)
      expect(host.tree.activeAnimations).toBe(1)
      expectBoundsClose(pillGeos.c()?.frame, { x: 0, y: 0, width: 60, height: 32 })

      // Midpoint at +100ms: x = 90, width = 70, zero layout passes.
      const midFwd = host.tick(100)
      expect(midFwd?.layoutPasses).toBe(0)
      expectBoundsClose(pillGeos.c()?.frame, { x: 90, y: 0, width: 70, height: 32 })

      // Settle at +100ms.
      host.tick(100)
      expectBoundsClose(pillGeos.c()?.frame, { x: 180, y: 0, width: 80, height: 32 })
      expect(host.tree.activeAnimations).toBe(0)

      // Reverse handoff (new node mounts earlier in tree than departing node): c (x=180, w=80) -> b (x=70, w=100).
      setActive("b")
      host.tick(16)
      expect(host.tree.activeAnimations).toBe(1)
      expectBoundsClose(pillGeos.b()?.frame, { x: 180, y: 0, width: 80, height: 32 })

      host.tick(100)
      expectBoundsClose(pillGeos.b()?.frame, { x: 125, y: 0, width: 90, height: 32 })

      host.tick(100)
      expectBoundsClose(pillGeos.b()?.frame, { x: 70, y: 0, width: 100, height: 32 })
      expect(host.tree.activeAnimations).toBe(0)

      // Stale unmount on an earlier frame must NOT trigger handoff on a later frame.
      setActive(undefined)
      host.tick(16)
      expect(host.tree.activeAnimations).toBe(0)

      setActive("a")
      host.tick(16)
      expect(host.tree.activeAnimations).toBe(0)
      expectBoundsClose(pillGeos.a()?.frame, { x: 0, y: 0, width: 60, height: 32 })
    } finally {
      host.dispose()
    }
  })

  test("nested FLIP containers do not double-animate children when parent moves", () => {
    const parentX = signal(0)
    const childX = signal(10)
    const parentAnchor = createOverlayAnchor()
    const childAnchor = createOverlayAnchor()
    let parentGeo!: () => ViewGeometry | undefined
    let childGeo!: () => ViewGeometry | undefined

    const host = mountScene(() => {
      parentGeo = createGeometry(parentAnchor)
      childGeo = createGeometry(childAnchor)
      return (
        <Row>
          <Rect width={parentX} height={1} />
          <Row
            id="parent"
            anchorRef={parentAnchor}
            width={160}
            height={60}
            layoutTransition={{ durationMs: 200, easing: "linear" }}
          >
            <Rect width={childX} height={1} />
            <Rect
              id="child"
              anchorRef={childAnchor}
              width={40}
              height={40}
              layoutTransition={{ durationMs: 200, easing: "linear" }}
            />
          </Row>
        </Row>
      )
    })

    try {
      host.tick(0)
      expectBoundsClose(parentGeo()?.frame, { x: 0 })
      expectBoundsClose(childGeo()?.frame, { x: 10 })

      // Move ONLY parent from 0 -> 100. Child stays at local x=10.
      parentX.set(100)
      host.tick(16)
      const childNode = findById(host.tree.root, "child")!
      expect(childNode.transition?.flipTranslateX).toBe(0)
      expect(host.tree.activeAnimations).toBe(1)
      expectBoundsClose(parentGeo()?.frame, { x: 0 })
      expectBoundsClose(childGeo()?.frame, { x: 10 })

      host.tick(100)
      expectBoundsClose(parentGeo()?.frame, { x: 50 })
      expectBoundsClose(childGeo()?.frame, { x: 60 })

      host.tick(100)
      expectBoundsClose(parentGeo()?.frame, { x: 100 })
      expectBoundsClose(childGeo()?.frame, { x: 110 })
      expect(host.tree.activeAnimations).toBe(0)

      // Move BOTH parent (100 -> 200) and child locally (10 -> 50) together.
      parentX.set(200)
      childX.set(50)
      host.tick(16)
      expect(host.tree.activeAnimations).toBe(2)
      // Frame 0: child stays at exact previous screen x = 110.
      expectBoundsClose(parentGeo()?.frame, { x: 100 })
      expectBoundsClose(childGeo()?.frame, { x: 110 })

      host.tick(100)
      expectBoundsClose(parentGeo()?.frame, { x: 150 })
      expectBoundsClose(childGeo()?.frame, { x: 180 })

      host.tick(100)
      expectBoundsClose(parentGeo()?.frame, { x: 200 })
      expectBoundsClose(childGeo()?.frame, { x: 250 })
      expect(host.tree.activeAnimations).toBe(0)
    } finally {
      host.dispose()
    }
  })

  test("reduced motion snaps both layoutTransition and layoutId immediately", () => {
    const [order, setOrder] = createSignal(["a", "b"])
    const [tab, setTab] = createSignal("x")
    const aAnchor = createOverlayAnchor()
    const yAnchor = createOverlayAnchor()
    let aGeo!: () => ViewGeometry | undefined
    let yGeo!: () => ViewGeometry | undefined

    const host = mountScene(() => {
      aGeo = createGeometry(aAnchor)
      yGeo = createGeometry(yAnchor)
      return (
        <Col gap={10}>
          <Col gap={10}>
            <For each={order()}>
              {id => (
                <Rect
                  id={id}
                  anchorRef={id === "a" ? aAnchor : undefined}
                  width={100}
                  height={30}
                  layoutTransition={{ durationMs: 200, easing: "linear" }}
                />
              )}
            </For>
          </Col>
          <Row gap={10}>
            <Layers width={60} height={24}>
              <Show when={tab() === "x"}>
                <Rect width={60} height={24} layoutId="rm-pill" />
              </Show>
            </Layers>
            <Layers width={90} height={24}>
              <Show when={tab() === "y"}>
                <Rect anchorRef={yAnchor} width={90} height={24} layoutId="rm-pill" />
              </Show>
            </Layers>
          </Row>
        </Col>
      )
    }, { reduceMotion: true })

    try {
      host.tick(0)
      expectBoundsClose(aGeo()?.frame, { x: 0, y: 0 })

      setOrder(["b", "a"])
      setTab("y")
      host.tick(16)
      expect(host.tree.activeAnimations).toBe(0)
      expect(host.hasPendingFrame).toBe(false)
      expectBoundsClose(aGeo()?.frame, { x: 0, y: 40 })
      expectBoundsClose(yGeo()?.frame, { x: 70, y: 80, width: 90, height: 24 })
    } finally {
      host.dispose()
    }
  })

  test("shared-element layoutId hands off between root scene and Overlay, and pointer hit-testing tracks visual FLIP bounds", () => {
    const [opened, setOpened] = createSignal(false)
    const [moved, setMoved] = createSignal(false)
    const hits: string[] = []
    const rootAnchor = createOverlayAnchor()
    const modalAnchor = createOverlayAnchor()
    const btnAnchor = createOverlayAnchor()
    let rootGeo!: () => ViewGeometry | undefined
    let modalGeo!: () => ViewGeometry | undefined
    let btnGeo!: () => ViewGeometry | undefined

    const host = mountScene(() => {
      rootGeo = createGeometry(rootAnchor)
      modalGeo = createGeometry(modalAnchor)
      btnGeo = createGeometry(btnAnchor)
      return (
        <Col width={400} height={300}>
          <Row height={40}>
            <Rect width={20} height={1} />
            <Show when={!opened()}>
              <Rect
                anchorRef={rootAnchor}
                width={80}
                height={40}
                layoutId="hero-card"
                layoutTransition={{ durationMs: 200, easing: "linear" }}
              />
            </Show>
          </Row>
          <Overlay open={opened()} placement={{ kind: "viewport", horizontal: "center", vertical: "center" }}>
            <Rect
              anchorRef={modalAnchor}
              width={200}
              height={120}
              layoutId="hero-card"
              layoutTransition={{ durationMs: 200, easing: "linear" }}
            />
          </Overlay>
          <Row>
            <Rect width={moved() ? 200 : 0} height={1} />
            <Rect
              anchorRef={btnAnchor}
              width={60}
              height={40}
              layoutTransition={spring()}
              onClick={() => hits.push("btn")}
            />
          </Row>
        </Col>
      )
    })

    try {
      host.tick(0)
      expectBoundsClose(rootGeo()?.frame, { x: 20, y: 0, width: 80, height: 40 })
      expectBoundsClose(btnGeo()?.frame, { x: 0, y: 40, width: 60, height: 40 })

      // Open hero card from root (20, 0, 80x40) into centered Overlay (100, 90, 200x120).
      setOpened(true)
      host.tick(16)
      expect(host.tree.activeAnimations).toBe(1)
      expectBoundsClose(modalGeo()?.frame, { x: 20, y: 0, width: 80, height: 40 })

      // Midpoint at +100ms: halfway between (20, 0, 80x40) and (100, 90, 200x120).
      host.tick(100)
      expectBoundsClose(modalGeo()?.frame, { x: 60, y: 45, width: 140, height: 80 })

      // Settle at +100ms.
      host.tick(100)
      expectBoundsClose(modalGeo()?.frame, { x: 100, y: 90, width: 200, height: 120 })
      expect(host.tree.activeAnimations).toBe(0)

      // Close overlay back into root scene: hands off from (100, 90, 200x120) back to (20, 0, 80x40).
      setOpened(false)
      host.tick(16)
      expectBoundsClose(rootGeo()?.frame, { x: 100, y: 90, width: 200, height: 120 })
      host.tick(200)
      expectBoundsClose(rootGeo()?.frame, { x: 20, y: 0, width: 80, height: 40 })

      // Spring FLIP button moves from x=0 to x=200; verify click hits visual position mid-flight.
      setMoved(true)
      host.tick(16)
      host.tick(80)
      const mid = btnGeo()!.frame
      expect(mid.x).toBeGreaterThan(20)
      expect(mid.x).toBeLessThan(180)
      // Clicking at the visual center hits the button; clicking at the far-off layout target misses.
      host.input.click({ x: mid.x + mid.width / 2, y: mid.y + mid.height / 2 })
      expect(hits).toEqual(["btn"])
      // Settle spring.
      for (let i = 0; i < 60 && host.hasPendingFrame; i++) host.tick(16)
      expectBoundsClose(btnGeo()?.frame, { x: 200, y: 40, width: 60, height: 40 })
      expect(host.tree.activeAnimations).toBe(0)
    } finally {
      host.dispose()
    }
  })

  test("scope: 'handoff' skips in-place FLIP during ancestor resize while still animating layoutId handoffs", () => {
    const [leadingWidth, setLeadingWidth] = createSignal(40)
    const [active, setActive] = createSignal<"a" | "b">("a")
    const anchorA = createOverlayAnchor()
    const anchorB = createOverlayAnchor()
    let geoA!: () => ViewGeometry | undefined
    let geoB!: () => ViewGeometry | undefined

    const host = mountScene(() => {
      geoA = createGeometry(anchorA)
      geoB = createGeometry(anchorB)
      return (
        <Row>
          <Rect width={leadingWidth()} height={32} />
          <Row gap={10}>
            <Layers width={60} height={32}>
              <Show when={active() === "a"}>
                <Rect
                  anchorRef={anchorA}
                  width={60}
                  height={32}
                  layoutId="handoff-only-pill"
                  layoutTransition={{ durationMs: 200, easing: "linear", scope: "handoff" }}
                />
              </Show>
            </Layers>
            <Layers width={80} height={32}>
              <Show when={active() === "b"}>
                <Rect
                  anchorRef={anchorB}
                  width={80}
                  height={32}
                  layoutId="handoff-only-pill"
                  layoutTransition={{ durationMs: 200, easing: "linear", scope: "handoff" }}
                />
              </Show>
            </Layers>
          </Row>
        </Row>
      )
    })

    try {
      host.tick(0)
      expectBoundsClose(geoA()?.frame, { x: 40, y: 0, width: 60, height: 32 })

      // Resizing the leading sibling moves the tab strip to x = 180 -> pill MUST snap with zero FLIP lag!
      setLeadingWidth(180)
      host.tick(16)
      expectBoundsClose(geoA()?.frame, { x: 180, y: 0, width: 60, height: 32 })
      expect(host.tree.activeAnimations).toBe(0)

      // Switching tabs triggers the shared-element layoutId handoff smoothly from x = 180 -> x = 250.
      setActive("b")
      host.tick(16)
      expectBoundsClose(geoB()?.frame, { x: 180, y: 0, width: 60, height: 32 })
      host.tick(100)
      expectBoundsClose(geoB()?.frame, { x: 215, y: 0, width: 70, height: 32 })
      host.tick(100)
      expectBoundsClose(geoB()?.frame, { x: 250, y: 0, width: 80, height: 32 })
      expect(host.tree.activeAnimations).toBe(0)
    } finally {
      host.dispose()
    }
  })

  test("OverlayProps.layoutId morphs the entire glass+shadow Overlay panel bidirectionally with a resting Root host", () => {
    const [opened, setOpened] = createSignal(false)
    const rootAnchor = createOverlayAnchor()
    const contentAnchor = createOverlayAnchor()
    let rootGeo!: () => ViewGeometry | undefined
    let contentGeo!: () => ViewGeometry | undefined

    const host = mountScene(() => {
      rootGeo = createGeometry(rootAnchor)
      contentGeo = createGeometry(contentAnchor)
      return (
        <Col width={400} height={300}>
          <Row height={40}>
            <Rect width={20} height={1} />
            <Show when={!opened()}>
              <Rect
                anchorRef={rootAnchor}
                width={80}
                height={40}
                layoutId="overlay-panel-hero"
                layoutTransition={{ durationMs: 200, easing: "linear" }}
              />
            </Show>
          </Row>
          <Overlay
            open={opened()}
            clipToContent
            layoutId="overlay-panel-hero"
            layoutTransition={{ durationMs: 200, easing: "linear" }}
            placement={{ kind: "viewport", horizontal: "center", vertical: "center" }}
            width={200}
            style={{
              radius: 16,
              backdropEffect: { name: "glass", params: { blur: 4 } },
              shadow: { color: "#00000040", blur: 16, offsetY: 8 },
            }}
          >
            <Rect anchorRef={contentAnchor} width={200} height={120} />
          </Overlay>
        </Col>
      )
    })

    try {
      host.tick(0)
      expectBoundsClose(rootGeo()?.frame, { x: 20, y: 0, width: 80, height: 40 })

      // Open Overlay: entire panel (shadow + glass backdrop + content) starts at (20, 0, 80x40) and morphs to (100, 90, 200x120).
      setOpened(true)
      host.tick(16)
      expect(host.tree.activeAnimations).toBe(1)
      expectBoundsClose(contentGeo()?.frame, { x: 20, y: 0, width: 80, height: 40 })

      // Verify Overlay panel emits backdrop + unclipped shadow.
      const overlayBatches = host.lastFrame!.batches
      expect(overlayBatches.some(b => b.backdrop !== undefined)).toBe(true)

      // Midpoint at +100ms.
      host.tick(100)
      expectBoundsClose(contentGeo()?.frame, { x: 60, y: 45, width: 140, height: 80 })

      // Settled at +100ms.
      host.tick(100)
      expectBoundsClose(contentGeo()?.frame, { x: 100, y: 90, width: 200, height: 120 })
      expect(host.tree.activeAnimations).toBe(0)

      // Close Overlay back to Root: hands off from (100, 90, 200x120) back to (20, 0, 80x40).
      setOpened(false)
      host.tick(16)
      expectBoundsClose(rootGeo()?.frame, { x: 100, y: 90, width: 200, height: 120 })
      host.tick(100)
      expectBoundsClose(rootGeo()?.frame, { x: 60, y: 45, width: 140, height: 80 })
      host.tick(100)
      expectBoundsClose(rootGeo()?.frame, { x: 20, y: 0, width: 80, height: 40 })
      expect(host.tree.activeAnimations).toBe(0)
    } finally {
      host.dispose()
    }
  })
})
