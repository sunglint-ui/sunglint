/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import {
  Col, For, Match, Rect, RouteView, Show, Switch, Text, Layers,
  createRouter, createSignal, onCleanup, rawColor,
  type TransitionSpec,
} from "@sunglint/ui"
import { layoutChildren, type HostNode } from "@sunglint/ui/host"
import { mountScene } from "./harness"


function idsOf(nodes: readonly HostNode[]): (string | number | undefined)[] {
  return nodes.map(n => n.spec.props.id)
}

function textsOf(root: HostNode, usePaint = false): string[] {
  const out: string[] = []
  const walk = (node: HostNode) => {
    if (node.spec.kind === "text" && node.spec.props.text) out.push(node.spec.props.text)
    const list = usePaint ? (node.paintChildren ?? node.layoutChildren) : node.layoutChildren
    for (const child of list) walk(child)
  }
  walk(root)
  return out
}

describe("Mount, unmount, and branch swap transitions", () => {
  test("asymmetric enterAnimation/exitAnimation durations and one-shot completion hooks", () => {
    const events: string[] = []
    const [open, setOpen] = createSignal(false)
    const host = mountScene(() => (
      <Col>
        <Show when={open()}>
          <Rect
            id="card"
            width={100}
            height={40}
            transition={{
              enter: { opacity: 0, translateY: 20 },
              exit: { opacity: 0, translateY: -10 },
              enterAnimation: { durationMs: 200, easing: "linear" },
              exitAnimation: { durationMs: 100, easing: "linear" },
              onEnterComplete: () => events.push("enter"),
              onExitComplete: () => events.push("exit"),
            }}
          />
        </Show>
      </Col>
    ))
    try {
      host.tick(0)
      const col = layoutChildren(host.tree.root)[0]
      expect(layoutChildren(col)).toHaveLength(0)

      // Enter takes 200ms.
      setOpen(true)
      const [card] = layoutChildren(col)
      host.tick(10) // start enter at t=10
      expect(card.transition!.translateY).toBeCloseTo(20, 4)
      expect(events).toEqual([])

      host.tick(100) // t=110 -> halfway through 200ms enter
      expect(card.transition!.translateY).toBeCloseTo(10, 4)
      expect(events).toEqual([])

      host.tick(100) // t=210 -> enter completes
      expect(card.transition!.translateY).toBeCloseTo(0, 4)
      expect(events).toEqual(["enter"])

      // Extra ticks do not re-fire onEnterComplete.
      host.tick(50)
      expect(events).toEqual(["enter"])

      // Exit takes 100ms (faster than 200ms enter).
      setOpen(false)
      host.tick(10) // start exit at t=270
      host.tick(50) // t=320 -> halfway through 100ms exit
      expect(card.transition!.translateY).toBeCloseTo(-5, 4)
      expect(events).toEqual(["enter"])

      host.tick(50) // t=370 -> exit completes and node unmounts before onExitComplete
      expect(layoutChildren(col)).toHaveLength(0)
      expect(events).toEqual(["enter", "exit"])
    } finally {
      host.dispose()
    }
  })

  test("completion hooks do not fire when enter is interrupted by exit, exit is reversed by restoreExit, or cancelled by disposal", () => {
    const events: string[] = []
    const [open, setOpen] = createSignal(false)
    const host = mountScene(() => (
      <Col>
        <Show when={open()}>
          <Rect
            id="card"
            width={80}
            height={40}
            transition={{
              enter: { opacity: 0, translateX: 40 },
              animation: { durationMs: 200, easing: "linear" },
              onEnterComplete: () => events.push("enter"),
              onExitComplete: () => events.push("exit"),
            }}
          />
        </Show>
      </Col>
    ))
    try {
      host.tick(0)
      const col = layoutChildren(host.tree.root)[0]

      // 1. Interrupt enter mid-way with exit -> onEnterComplete must NOT fire.
      setOpen(true)
      host.tick(10) // start enter
      host.tick(100) // halfway
      expect(events).toEqual([])

      setOpen(false)
      host.tick(10) // start exit
      host.tick(100) // halfway through exit
      expect(events).toEqual([])

      // 2. Reverse exit mid-way via restoreExit -> onExitComplete must NOT fire; new enter completes once.
      setOpen(true)
      host.tick(10) // reverse to enter
      host.tick(200) // finish enter
      expect(events).toEqual(["enter"])
      expect(layoutChildren(col)).toHaveLength(1)

      // 3. Start exit and dispose tree mid-exit -> onExitComplete must NOT fire on cancel.
      setOpen(false)
      host.tick(10)
      host.tick(50)
      host.dispose()
      expect(events).toEqual(["enter"])
    } finally {
      host.dispose()
    }
  })

  test("<Show transition> attaches to single root and JSX fragments, while child-owned transition takes precedence", () => {
    const [open, setOpen] = createSignal(false)
    const branchSpec: TransitionSpec = {
      enter: { opacity: 0, translateY: 24 },
      animation: { durationMs: 100, easing: "linear" },
    }
    const ownSpec: TransitionSpec = {
      enter: { translateX: 100 },
      animation: { durationMs: 200, easing: "linear" },
    }
    const host = mountScene(() => (
      <Col>
        <Show when={open()} transition={branchSpec}>
          <>
            <Rect id="first" width={40} height={20} transform={{ scale: 1 }} />
            <Rect id="owned" width={40} height={20} transition={ownSpec} />
            <Rect id="third" width={40} height={20} />
          </>
        </Show>
      </Col>
    ))
    try {
      host.tick(0)
      const col = layoutChildren(host.tree.root)[0]

      setOpen(true)
      const [first, owned, third] = layoutChildren(col)
      // Even `first` (which already had a `transform` presentation track) receives the branch enter transition.
      expect(first.transition!.translateY).toBe(24)
      expect(third.transition!.translateY).toBe(24)
      // `owned` keeps its own transition spec instead of being overwritten by the branch spec.
      expect(owned.transition!.translateX).toBe(100)
      expect(owned.transition!.translateY).toBe(0)

      host.tick(10)
      host.tick(100) // branchSpec finishes at 100ms, ownSpec halfway
      expect(first.transition!.translateY).toBeCloseTo(0, 4)
      expect(third.transition!.translateY).toBeCloseTo(0, 4)
      expect(owned.transition!.translateX).toBeCloseTo(50, 4)

      host.tick(100)
      expect(owned.transition!.translateX).toBeCloseTo(0, 4)

      // Closing retains all three until the slowest exit (owned: 200ms) finishes.
      setOpen(false)
      host.tick(10)
      host.tick(100)
      expect(layoutChildren(col)).toHaveLength(3)
      host.tick(100)
      expect(layoutChildren(col)).toHaveLength(0)
    } finally {
      host.dispose()
    }
  })

  test("<Show keyed mode='wait'> sequences out-in, skips intermediate rapid swaps A -> B -> C, and reverses non-keyed A -> false -> A", () => {
    const mounted: string[] = []
    const cleaned: string[] = []
    const [tab, setTab] = createSignal<"a" | "b" | "c">("a")
    const [open, setOpen] = createSignal(true)
    let nonKeyedMounts = 0

    const host = mountScene(() => (
      <Col>
        <Show
          when={tab()}
          keyed
          mode="wait"
          transition={{
            enter: { opacity: 0, translateY: 10 },
            exit: { opacity: 0, translateY: -10 },
            animation: { durationMs: 100, easing: "linear" },
          }}
        >
          {active => {
            const key = active()
            mounted.push(key)
            onCleanup(() => cleaned.push(key))
            return <Text text={`tab-${key}`} />
          }}
        </Show>
        <Show
          when={open()}
          mode="wait"
          fallback={<Text text="closed" />}
          transition={{
            enter: { opacity: 0 },
            animation: { durationMs: 100, easing: "linear" },
          }}
        >
          {() => {
            nonKeyedMounts++
            return <Text text="open" />
          }}
        </Show>
      </Col>
    ))
    try {
      host.tick(0)
      expect(mounted).toEqual(["a"])
      expect(textsOf(host.tree.root)).toEqual(["tab-a", "open"])
      expect(nonKeyedMounts).toBe(1)

      // 1. Keyed out-in swap: A starts exiting, B is NOT mounted yet.
      setTab("b")
      host.tick(10) // start A's exit
      host.tick(50) // A halfway out
      expect(mounted).toEqual(["a"])
      expect(cleaned).toEqual([])
      expect(textsOf(host.tree.root)).toEqual(["tab-a", "open"])

      // 2. Rapid A -> B -> C mid-exit: replaces pending B with C (B is NEVER mounted).
      setTab("c")
      host.tick(50) // A finishes exiting -> C mounts immediately
      expect(mounted).toEqual(["a", "c"])
      expect(cleaned).toEqual(["a"])
      expect(textsOf(host.tree.root)).toEqual(["tab-c", "open"])

      host.tick(100) // C finishes entering
      expect(host.tree.activeAnimations).toBe(0)

      // 3. Non-keyed A -> false -> A mid-exit reverses via restoreExit without remounting or mounting fallback.
      setOpen(false)
      host.tick(10) // start exiting "open"
      host.tick(50) // halfway out -> "closed" fallback still not mounted
      expect(textsOf(host.tree.root)).toEqual(["tab-c", "open"])

      setOpen(true)
      host.tick(10)
      host.tick(100)
      expect(nonKeyedMounts).toBe(1)
      expect(textsOf(host.tree.root)).toEqual(["tab-c", "open"])
    } finally {
      host.dispose()
    }
  })

  test("<Show keyed mode='popLayout'> freezes exiting bounds in PaintTree, removes from layoutChildren, and ignores pointer hits", () => {
    const clicks: string[] = []
    const [tab, setTab] = createSignal<"a" | "b">("a")
    const host = mountScene(() => (
      <Col>
        <Show
          when={tab()}
          keyed
          mode="popLayout"
          transition={{
            enter: { opacity: 0 },
            exit: { opacity: 0 },
            animation: { durationMs: 100, easing: "linear" },
          }}
        >
          {active => {
            const id = active()
            return (
              <Rect
                id={id}
                width={120}
                height={40}
                style={{ fill: rawColor(id === "a" ? "#ff0000" : "#00ff00") }}
                onClick={() => clicks.push(id)}
              />
            )
          }}
        </Show>
        <Rect id="sibling" width={120} height={30} />
      </Col>
    ))
    try {
      host.tick(0)
      const col = layoutChildren(host.tree.root)[0]
      const [nodeA, sibling] = layoutChildren(col)
      expect(nodeA.bounds).toEqual({ x: 0, y: 0, width: 120, height: 40 })
      expect(sibling.bounds).toEqual({ x: 0, y: 40, width: 120, height: 30 })

      // Swap A -> B with popLayout: A exits out of layout flow while B immediately takes (0, 0).
      setTab("b")
      host.tick(10) // layout + paint + start transitions
      const inFlow = layoutChildren(col)
      expect(idsOf(inFlow)).toEqual(["b", "sibling"])
      const [nodeB] = inFlow
      expect(nodeB.bounds).toEqual({ x: 0, y: 0, width: 120, height: 40 })
      expect(sibling.bounds).toEqual({ x: 0, y: 40, width: 120, height: 30 })

      // Exiting A stays in paintChildren BEFORE B (so B paints above A) at its frozen bounds.
      expect(col.paintChildren).toBeDefined()
      expect(idsOf(col.paintChildren!)).toEqual(["a", "b", "sibling"])
      expect(nodeA.bounds).toEqual({ x: 0, y: 0, width: 120, height: 40 })

      // Pointer clicks at (60, 20) hit live B and never hit exiting A.
      host.input.click({ x: 60, y: 20 })
      expect(clicks).toEqual(["b"])

      // Once A's exit completes, paintChildren clears back to undefined.
      host.tick(100)
      expect(col.paintChildren).toBeUndefined()
      expect(idsOf(layoutChildren(col))).toEqual(["b", "sibling"])
    } finally {
      host.dispose()
    }
  })

  test("<Switch mode='wait' | 'sync'> passes (prevIndex, nextIndex) and paints entering branch above exiting branch in sync mode", () => {
    const calls: [number, number][] = []
    const [step, setStep] = createSignal<number>(0)
    const [syncStep, setSyncStep] = createSignal<number>(0)

    const host = mountScene(() => (
      <Col>
        <Switch
          mode="wait"
          fallback={<Text text="fallback" />}
          transition={(prev, next) => {
            calls.push([prev, next])
            return {
              enter: { opacity: 0, translateX: next > prev ? 20 : -20 },
              exit: { opacity: 0, translateX: next > prev ? -20 : 20 },
              animation: { durationMs: 100, easing: "linear" },
            }
          }}
        >
          <Match when={step() === 0}><Text text="zero" /></Match>
          <Match when={step() === 1}><Text text="one" /></Match>
          <Match when={step() === 2}><Text text="two" /></Match>
        </Switch>
        <Layers width={100} height={40}>
          <Switch
            mode="sync"
            transition={{ enter: { opacity: 0 }, animation: { durationMs: 100, easing: "linear" } }}
          >
            <Match when={syncStep() === 0}><Rect id="s0" width={100} height={40} /></Match>
            <Match when={syncStep() === 1}><Rect id="s1" width={100} height={40} /></Match>
          </Switch>
        </Layers>
      </Col>
    ))
    try {
      host.tick(0)
      expect(calls).toEqual([[-1, 0]])
      expect(textsOf(host.tree.root)).toEqual(["zero"])

      // Wait mode: 0 -> 1 -> 2 mid-exit skips 1 and transitions directly to 2.
      setStep(1)
      host.tick(10)
      host.tick(40)
      expect(textsOf(host.tree.root)).toEqual(["zero"])

      setStep(2)
      host.tick(60) // 0 completes exit -> 2 mounts
      expect(textsOf(host.tree.root)).toEqual(["two"])
      expect(calls).toEqual([[-1, 0], [0, 1], [0, 2]])

      // Switch to fallback (-1).
      host.tick(100) // finish 2 enter
      setStep(99)
      host.tick(10)
      host.tick(100)
      expect(textsOf(host.tree.root)).toEqual(["fallback"])
      expect(calls[calls.length - 1]).toEqual([2, -1])

      // Sync mode in Layers: outgoing s0 flattens BEFORE incoming s1 so s1 paints on top.
      const col = layoutChildren(host.tree.root)[0]
      const layers = layoutChildren(col)[1]
      setSyncStep(1)
      host.tick(10)
      expect(idsOf(layoutChildren(layers))).toEqual(["s0", "s1"])
      host.tick(100)
      expect(idsOf(layoutChildren(layers))).toEqual(["s1"])
    } finally {
      host.dispose()
    }
  })

  test("<RouteView> supports mode='sync' | 'wait' and direction-aware transition(from, to)", () => {
    const order = ["/home", "/docs", "/settings"] as const
    type Route = (typeof order)[number]
    const seen: [Route | undefined, Route][] = []

    const router = createRouter<Route>({
      initial: "/home",
      routes: {
        "/home": () => <Rect id="/home" width={100} height={40} />,
        "/docs": () => <Rect id="/docs" width={100} height={40} />,
        "/settings": () => <Rect id="/settings" width={100} height={40} />,
      },
    })

    const host = mountScene(() => (
      <Layers width={100} height={40}>
        <RouteView
          router={router}
          mode="sync"
          transition={(from, to) => {
            seen.push([from, to])
            const forward = from === undefined || order.indexOf(to) >= order.indexOf(from)
            return {
              enter: { opacity: 0, translateX: forward ? 40 : -40 },
              exit: { opacity: 0, translateX: forward ? -40 : 40 },
              animation: { durationMs: 100, easing: "linear" },
            }
          }}
        />
      </Layers>
    ))
    try {
      host.tick(0)
      const layers = layoutChildren(host.tree.root)[0]
      expect(seen).toEqual([[undefined, "/home"]])
      expect(idsOf(layoutChildren(layers))).toEqual(["/home"])

      // Forward navigation: /home exits to -40, /docs enters from +40 (painted above /home).
      router.navigate("/docs")
      const [exitingHome, enteringDocs] = layoutChildren(layers)
      expect(idsOf([exitingHome, enteringDocs])).toEqual(["/home", "/docs"])
      expect(enteringDocs.transition!.translateX).toBe(40)
      host.tick(10) // start both at t=10
      host.tick(50) // halfway
      expect(exitingHome.transition!.translateX).toBeCloseTo(-20, 4)
      expect(enteringDocs.transition!.translateX).toBeCloseTo(20, 4)
      host.tick(50) // settle
      expect(idsOf(layoutChildren(layers))).toEqual(["/docs"])

      // Backward navigation: /docs exits to +40, /home enters from -40.
      router.navigate("/home")
      const [exitingDocs, enteringHome] = layoutChildren(layers)
      expect(idsOf([exitingDocs, enteringHome])).toEqual(["/docs", "/home"])
      expect(enteringHome.transition!.translateX).toBe(-40)
      host.tick(10)
      host.tick(50)
      expect(exitingDocs.transition!.translateX).toBeCloseTo(20, 4)
      expect(enteringHome.transition!.translateX).toBeCloseTo(-20, 4)
      host.tick(50)
      expect(idsOf(layoutChildren(layers))).toEqual(["/home"])
      expect(seen).toEqual([[undefined, "/home"], ["/home", "/docs"], ["/docs", "/home"]])
    } finally {
      host.dispose()
    }

    // RouteView mode="wait" sequences outgoing page before incoming page mounts.
    const waitMounts: Route[] = []
    const waitRouter = createRouter<Route>({
      initial: "/home",
      routes: {
        "/home": () => { waitMounts.push("/home"); return <Text text="home" /> },
        "/docs": () => { waitMounts.push("/docs"); return <Text text="docs" /> },
        "/settings": () => { waitMounts.push("/settings"); return <Text text="settings" /> },
      },
    })
    const waitHost = mountScene(() => (
      <Col>
        <RouteView
          router={waitRouter}
          mode="wait"
          transition={{ enter: { opacity: 0 }, animation: { durationMs: 100, easing: "linear" } }}
        />
      </Col>
    ))
    try {
      waitHost.tick(0)
      expect(waitMounts).toEqual(["/home"])
      waitRouter.navigate("/docs")
      waitHost.tick(10)
      waitHost.tick(50)
      expect(waitMounts).toEqual(["/home"])
      waitHost.tick(50)
      expect(waitMounts).toEqual(["/home", "/docs"])
      expect(textsOf(waitHost.tree.root)).toEqual(["docs"])
    } finally {
      waitHost.dispose()
    }
  })

  test("<For> keeps middle-item exits anchored in place (both heightFactor collapse and popLayout) and animates fallback exit", () => {
    const [syncItems, setSyncItems] = createSignal(["a", "b", "c"])
    const [popItems, setPopItems] = createSignal<string[]>([])

    const host = mountScene(() => (
      <Col>
        <Col id="sync-list">
          <For
            each={syncItems()}
            transition={{
              enter: { heightFactor: 0, opacity: 0 },
              exit: { heightFactor: 0, opacity: 0 },
              animation: { durationMs: 100, easing: "linear" },
            }}
          >
            {id => <Rect id={id} width={100} height={30} />}
          </For>
        </Col>
        <Col id="pop-list">
          <For
            each={popItems()}
            mode="popLayout"
            fallback={<Rect id="empty" width={100} height={24} />}
            transition={{
              enter: { opacity: 0, scale: 0.96 },
              exit: { opacity: 0, scale: 0.96 },
              animation: { durationMs: 100, easing: "linear" },
            }}
          >
            {id => <Rect id={id} width={100} height={30} />}
          </For>
        </Col>
      </Col>
    ))
    try {
      host.tick(0)
      const rootCol = layoutChildren(host.tree.root)[0]
      const [syncCol, popCol] = layoutChildren(rootCol)

      // 1. Middle item "b" collapses in place between "a" and "c" instead of jumping to the end.
      expect(idsOf(layoutChildren(syncCol))).toEqual(["a", "b", "c"])
      setSyncItems(["a", "c"])
      host.tick(10) // start collapse
      expect(idsOf(layoutChildren(syncCol))).toEqual(["a", "b", "c"])
      host.tick(50) // halfway collapsed: b is ~15px tall so c sits at y=45
      const [, nodeB, nodeC] = layoutChildren(syncCol)
      expect(nodeB.bounds.height).toBeCloseTo(15, 2)
      expect(nodeC.bounds.y).toBeCloseTo(45, 2)
      host.tick(50) // b finishes and unmounts; c sits at y=30
      expect(idsOf(layoutChildren(syncCol))).toEqual(["a", "c"])
      expect(layoutChildren(syncCol)[1].bounds.y).toBeCloseTo(30, 2)

      // 2. Pop-list starts on fallback "empty"; adding items animates "empty" out with popLayout.
      expect(idsOf(layoutChildren(popCol))).toEqual(["empty"])
      setPopItems(["x", "y", "z"])
      host.tick(10)
      expect(idsOf(layoutChildren(popCol))).toEqual(["x", "y", "z"])
      expect(idsOf(popCol.paintChildren!)).toEqual(["empty", "x", "y", "z"])
      host.tick(100)
      expect(popCol.paintChildren).toBeUndefined()
      expect(idsOf(layoutChildren(popCol))).toEqual(["x", "y", "z"])

      // 3. Removing middle item "y" with popLayout removes it from layout immediately while keeping it painted in place.
      const [, nodeY] = layoutChildren(popCol)
      const frozenY = { ...nodeY.bounds }
      setPopItems(["x", "z"])
      host.tick(10)
      expect(idsOf(layoutChildren(popCol))).toEqual(["x", "z"])
      expect(idsOf(popCol.paintChildren!)).toEqual(["x", "y", "z"])
      expect(nodeY.bounds).toEqual(frozenY)
      // "z" immediately slides to y's former y position in layout.
      expect(layoutChildren(popCol)[1].bounds.y).toBe(frozenY.y)

      host.tick(100)
      expect(popCol.paintChildren).toBeUndefined()
      expect(idsOf(layoutChildren(popCol))).toEqual(["x", "z"])
    } finally {
      host.dispose()
    }
  })

  test("reduced motion completes mode='wait' synchronously and fires completion hooks cleanly", () => {
    const events: string[] = []
    const [tab, setTab] = createSignal<"a" | "b">("a")
    const host = mountScene(() => (
      <Col>
        <Show
          when={tab()}
          keyed
          mode="wait"
          transition={{
            enter: { opacity: 0, translateY: 16 },
            exit: { opacity: 0, translateY: -16 },
            animation: { durationMs: 250, easing: "linear" },
            onEnterComplete: () => events.push("enter"),
            onExitComplete: () => events.push("exit"),
          }}
        >
          {active => <Text text={`page-${active()}`} />}
        </Show>
      </Col>
    ), { reduceMotion: true })
    try {
      host.tick(0)
      expect(textsOf(host.tree.root)).toEqual(["page-a"])
      expect(events).toEqual([])

      // Under reduced motion, swapping A -> B in mode="wait" unmounts A and mounts B synchronously.
      setTab("b")
      expect(textsOf(host.tree.root)).toEqual(["page-b"])
      expect(events).toEqual(["exit"])

      // First tick settles B's reduced-motion enter hook without delay.
      host.tick(16)
      expect(events).toEqual(["exit", "enter"])
      expect(host.tree.activeAnimations).toBe(0)
    } finally {
      host.dispose()
    }
  })
})
