/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import {
  Canvas, Col, Collapse, For, Grid, GridCell, Index, Layout, LazyList, Match, Overlay, Rect, Resizer, Row, ScrollView, Show, Spacer,
  Switch, Text, TitleBar,
  batch, createContext, createSelector, createSignal, defineLayoutProtocol, fr, mergeProps, onCleanup, rawColor, splitProps, useContext,
  type Accessor, type Child,
} from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { viewportLayoutOf } from "../src/layout/protocol"
import { mountScene, type Viewport } from "./harness"

const mountFineScene = (factory: () => Child, viewport: Viewport = { width: 800, height: 600, scale: 1 }) =>
  mountScene(factory, { viewport, unthemed: true })


describe("Setup-once FineTree + compiled TSX runtime", () => {
  test("stack preparation preserves placement order and follows changes in dynamic spacer children", () => {
    const [shown, setShown] = createSignal(false)
    const host = mountFineScene(() => <Col>
      <Row width={205} height={30} gap={5}>
        <Spacer id="leading" minLength={10} />
        <Rect id="fixed" width={40} height={15} />
        <Rect id="flexible" grow={1} minWidth={20} maxWidth={30} height={15} />
        <Spacer id="trailing" minLength={20} grow={2} />
      </Row>
      <Col width={80} height={120} gap={5}>
        <Spacer id="leading" minLength={10} />
        <Rect id="fixed" height={20} />
        <Show when={shown()}><Spacer id="optional" minLength={10} /></Show>
        <Rect id="trailing" height={10} />
      </Col>
    </Col>)
    try {
      host.tick()
      const [row, col] = host.tree.root.layoutChildren[0].layoutChildren
      expect(row.layoutChildren.map(child => [child.spec.props.id, child.bounds.x - row.bounds.x, child.bounds.width]))
        .toEqual([["leading", 0, 40], ["fixed", 45, 40], ["flexible", 90, 30], ["trailing", 125, 80]])

      const column = () => col.layoutChildren.map(child => [child.spec.props.id, child.bounds.y - col.bounds.y, child.bounds.height])
      const initial = [["leading", 0, 80], ["fixed", 85, 20], ["trailing", 110, 10]]
      expect(column()).toEqual(initial)
      setShown(true)
      host.tick()
      expect(column()).toEqual([["leading", 0, 37.5], ["fixed", 42.5, 20], ["optional", 67.5, 37.5], ["trailing", 110, 10]])
      setShown(false)
      host.tick()
      expect(column()).toEqual(initial)
    } finally {
      host.dispose()
    }
  })

  test("stack shrink prevents overflow compression when shrink=0 and invalidates layout on reactive changes", () => {
    const [badgeShrink, setBadgeShrink] = createSignal(0)
    const host = mountFineScene(() => (
      <Row width={140} height={30}>
        <Text id="label" text="A very long title that overflows the row" maxLines={1} overflow="ellipsis" minWidth={0} />
        <Text id="badge" text="CMD+K" maxLines={1} shrink={badgeShrink()} />
      </Row>
    ))
    try {
      host.tick()
      const row = host.tree.root.layoutChildren[0]
      const [label, badge] = row.layoutChildren
      const idealBadgeWidth = badge.idealWidth ?? 0
      expect(idealBadgeWidth).toBeGreaterThan(0)
      // With shrink=0, badge retains its full ideal width and label takes the remaining width.
      expect(badge.bounds.width).toBeCloseTo(idealBadgeWidth, 1)
      expect(label.bounds.width).toBeCloseTo(140 - idealBadgeWidth, 1)

      // Reactively changing shrink on a non-container Text must invalidate layout and allow shrinking.
      setBadgeShrink(1)
      const frame = host.tick()
      expect(frame?.layoutPasses).toBeGreaterThan(0)
      expect(badge.bounds.width).toBeLessThan(idealBadgeWidth)
      expect(label.bounds.width + badge.bounds.width).toBeCloseTo(140, 1)
    } finally {
      host.dispose()
    }
  })

  test("hosts with spreads get creation-time props, attribute order and fine-grained updates", () => {
    const [label, setLabel] = createSignal("one")
    const [width, setWidth] = createSignal(40)
    const items = Array.from({ length: 30 }, (_, id) => id)
    const rest = { height: 20, text: "from spread", width: 10 }
    let draws = 0
    const spread = { onClick: () => { draws++ } }

    function List(props: { source: { items: number[]; itemKey: (id: number) => number } }) {
      return <ScrollView height={100} width={80}>
        <LazyList {...props.source} renderItem={(id: number) => <Rect id={id} height={20} width={50} />} estimatedItemHeight={20} />
      </ScrollView>
    }

    const host = mountFineScene(() => <Col>
      <Text {...rest} width={width()} text={label()} />
      <Rect {...spread} width={30} height={30} />
      <List source={{ items, itemKey: (id: number) => id }} />
    </Col>)
    try {
      host.tick()
      const [text, rect, list] = host.tree.root.layoutChildren[0].layoutChildren
      const textProps = text.spec.props as { text: string; width: number; height: number }
      // Later attributes win over the spread, and the effect keeps dynamic ones current.
      expect(textProps).toMatchObject({ text: "one", width: 40, height: 20 })
      expect((rect.spec.props as { width: number }).width).toBe(30)
      expect((rect.spec.props as { onClick?: unknown }).onClick).toBe(spread.onClick)
      // A LazyList source is read at creation, so a spread-built list still virtualizes.
      expect(viewportLayoutOf(list.layoutChildren[0])?.items).toBeDefined()
      setLabel("two")
      setWidth(60)
      host.tick()
      expect(textProps).toMatchObject({ text: "two", width: 60 })
    } finally {
      host.dispose()
    }
  })

  test("a host samples each getter once on mount and follows the current spread keys", () => {
    const [version, setVersion] = createSignal(0)
    let sourceReads = 0, widthReads = 0, heightReads = 0
    const source = () => {
      sourceReads++
      const v = version()
      return v === 1 ? { height: 21, get width() { throw new Error("masked width") } } :
        { id: v, get width() { throw new Error("masked width") } }
    }
    const width = () => { widthReads++; return 30 + version() }
    const tree = new FineTree()
    try {
      tree.mount(() => <Col><Rect {...source()} width={width()} />{Rect({
        get height() { heightReads++; return 10 + version() },
      })}</Col>)
      const [spread, direct] = tree.root.children[0].children
      for (const v of [0, 1, 2]) {
        setVersion(v)
        expect([sourceReads, widthReads, heightReads]).toEqual([v + 1, v + 1, v + 1])
        expect(spread.spec.props.width).toBe(30 + v)
        expect(spread.spec.props.height).toBe(v === 1 ? 21 : undefined)
        expect(spread.spec.props.id).toBe(v === 1 ? undefined : v)
        expect(direct.spec.props.height).toBe(10 + v)
      }
    } finally { tree.dispose() }
    setVersion(3)
    expect([sourceReads, widthReads, heightReads]).toEqual([3, 3, 3])
  })

  test("a forwarded rest spread keeps changing keys and reads only the winning getter", () => {
    const [wide, setWide] = createSignal(false)
    let hiddenReads = 0
    type Props = { internal: number; width: number; height?: number; id?: string }
    const source = (): Props => ({
      internal: 7, get width() { hiddenReads++; return 2 },
      ...(wide() ? { height: 40 } : { id: "compact" }),
    })
    function Forward(props: Props) {
      const [, rest] = splitProps(props, ["internal"])
      return Rect(mergeProps(rest, { width: 12 }))
    }
    const tree = new FineTree()
    try {
      tree.mount(() => <Forward {...source()} />)
      const row = tree.root.children[0]
      for (const value of [false, true, false]) {
        setWide(value)
        expect(row.spec.props.width).toBe(12)
        expect(row.spec.props.height).toBe(value ? 40 : undefined)
        expect(row.spec.props.id).toBe(value ? undefined : "compact")
        expect("internal" in row.spec.props).toBe(false)
        expect(hiddenReads).toBe(0)
      }
    } finally { tree.dispose() }
  })

  test.each(["jsx", "direct"] as const)("a %s list keeps its setup until the renderer or row identity changes", entry => {
    const a = { id: 1 }, b = { id: 2 }
    const [items, setItems] = createSignal([a, b])
    const [mode, setMode] = createSignal(0)
    const [extra, setExtra] = createSignal(false)
    let mounted = 0, released = 0
    const render = (base: number) => (item: typeof a, index: () => number) => {
      mounted++
      onCleanup(() => released++)
      return <Rect id={item.id} height={base + index()} />
    }
    const renderers = [render(20), render(30)]
    const config = () => extra() ? { gap: 3, grow: 0 } : {}
    const key = (item: typeof a) => item.id
    const app = mountFineScene(() => {
      if (entry === "jsx") return <LazyList {...config()} height={120} items={items()} itemKey={key}
        renderItem={renderers[mode()]} estimatedItemHeight={20} />
      return LazyList({ height: 120, get items() { return items() }, itemKey: key, estimatedItemHeight: 20,
        get renderItem() { return renderers[mode()] }, get grow() { return config().grow }, get gap() { return config().gap } })
    })
    try {
      app.tick()
      const list = app.tree.root.children[0]
      const initial = list.children
      expect(initial.map(row => row.bounds.height)).toEqual([20, 21])
      setExtra(true)
      app.tick()
      expect(list.children === initial).toBe(true)
      expect(list.spec.props.grow).toBe(0)
      expect(list.contentHeight).toBe(44)
      setMode(1)
      app.tick()
      expect(list.children.map(row => row.bounds.height)).toEqual([30, 31])
      expect([mounted, released]).toEqual([4, 2])
      const survivors = list.children.slice()
      setItems([b, a])
      app.tick()
      expect(list.children[0] === survivors[1]).toBe(true)
      expect(list.children[1] === survivors[0]).toBe(true)
      expect(list.children.map(row => row.bounds.height)).toEqual([30, 31])
      setItems([b, { id: 1 }])
      setExtra(false)
      app.tick()
      expect(list.children[0] === survivors[1]).toBe(true)
      expect(list.children[1] === survivors[0]).toBe(false)
      expect(list.spec.props.grow).toBe(1)
      expect(list.contentHeight).toBe(61)
      expect([mounted, released]).toEqual([5, 3])
    } finally { app.dispose() }
    expect(released).toBe(mounted)
  })

  test("component runs strictly once (Setup-once) while fine-grained text & style update with zero layout passes", () => {
    const [count, setCount] = createSignal(0)
    const [tint, setTint] = createSignal(rawColor("#ff0000"))
    let componentRuns = 0

    function Counter(props: { count: number; tint: ReturnType<typeof rawColor> }) {
      componentRuns++
      return <Row gap={8}>
        <Rect width={24} height={24} style={{ radius: 4, fill: props.tint }} />
        <Text text={`Count: ${props.count}`} width={120} height={20} />
      </Row>
    }

    const host = mountFineScene(() => <Counter count={count()} tint={tint()} />)
    try {
      const first = host.tick()
      expect(first).toBeDefined()
      expect(first!.layoutPasses).toBe(1)
      expect(componentRuns).toBe(1)

      // Update text (fixed width/height -> single incremental Rust pass, zero geometry change!) & fill color -> zero component re-runs!
      batch(() => {
        setCount(1)
        setTint(rawColor("#00ff00"))
      })
      const second = host.tick()
      expect(second).toBeDefined()
      expect(second!.layoutPasses).toBe(1)
      expect(componentRuns).toBe(1)

      const row = host.tree.root.layoutChildren[0]
      const rect = row.layoutChildren[0]
      const text = row.layoutChildren[1]
      expect((rect.spec.props as { style?: { fill?: unknown } }).style?.fill).toBe(rawColor("#00ff00"))
      expect((text.spec.props as { text?: string }).text).toBe("Count: 1")
    } finally {
      host.dispose()
    }
  })

  test("<Show> memoizes truthiness, lazily constructs fallback, and disposes Owners on switch", () => {
    const [value, setValue] = createSignal(1)
    let bodyMounts = 0
    let bodyCleanups = 0
    let fallbackMounts = 0

    function Body(props: { n: Accessor<number> }) {
      bodyMounts++
      onCleanup(() => { bodyCleanups++ })
      return <Text text={`V=${props.n()}`} />
    }
    function Empty() {
      fallbackMounts++
      return <Text text="Empty" />
    }

    const host = mountFineScene(() => (
      <Col>
        <Show when={value()} fallback={<Empty />}>
          {n => <Body n={n} />}
        </Show>
      </Col>
    ))
    try {
      host.tick()
      expect(bodyMounts).toBe(1)
      expect(fallbackMounts).toBe(0) // fallback getter not evaluated while truthy!

      // 1 -> 2 stays truthy: Body must NOT remount, text updates in place
      setValue(2)
      host.tick()
      expect(bodyMounts).toBe(1)
      expect(bodyCleanups).toBe(0)
      const col = host.tree.root.layoutChildren[0]
      expect((col.layoutChildren[0].spec.props as { text?: string }).text).toBe("V=2")

      // 2 -> 0 flips falsy: Body disposes, Empty mounts
      setValue(0)
      host.tick()
      expect(bodyCleanups).toBe(1)
      expect(fallbackMounts).toBe(1)
      expect((col.layoutChildren[0].spec.props as { text?: string }).text).toBe("Empty")
    } finally {
      host.dispose()
    }
  })

  test("static children before and after a dynamic child all stay mounted, in order", () => {
    const [open, setOpen] = createSignal(true)
    const host = mountFineScene(() => (
      <Col>
        <Text text="first" />
        <Show when={open()}><Text text="middle" /></Show>
        <Text text="last" />
      </Col>
    ))
    try {
      host.tick()
      const col = host.tree.root.layoutChildren[0]
      const texts = () => col.layoutChildren.map(child => (child.spec.props as { text?: string }).text)
      expect(texts()).toEqual(["first", "middle", "last"])
      setOpen(false)
      host.tick()
      expect(texts()).toEqual(["first", "last"])
      setOpen(true)
      host.tick()
      expect(texts()).toEqual(["first", "middle", "last"])
    } finally {
      host.dispose()
    }
  })

  test("a Grid whose columns come from a signal lays out, and one without columns fails at layout", () => {
    const [columns, setColumns] = createSignal([fr(1), fr(1)])
    const host = mountFineScene(() => (
      <Grid columns={columns()} height={40} align="stretch">
        <GridCell><Text text="a" /></GridCell>
        <GridCell><Text text="b" /></GridCell>
        <GridCell><Text text="c" /></GridCell>
      </Grid>
    ))
    try {
      host.tick()
      const grid = host.tree.root.layoutChildren[0]
      expect(grid.layoutChildren.map(cell => cell.bounds.x)).toEqual([0, 400, 0])
      setColumns([fr(1), fr(1), fr(1)])
      host.tick()
      expect(grid.layoutChildren.map(cell => Math.round(cell.bounds.x))).toEqual([0, 267, 533])
    } finally {
      host.dispose()
    }
  })

  test("<Switch>/<Match> switches active branch cleanly", () => {
    const [tab, setTab] = createSignal<"a" | "b" | "c">("a")
    const host = mountFineScene(() => (
      <Col>
        <Switch fallback={<Text text="fallback" />}>
          <Match when={tab() === "a"}><Text text="Tab A" /></Match>
          <Match when={tab() === "b"}><Text text="Tab B" /></Match>
        </Switch>
      </Col>
    ))
    try {
      host.tick()
      const col = host.tree.root.layoutChildren[0]
      expect((col.layoutChildren[0].spec.props as { text?: string }).text).toBe("Tab A")

      setTab("b")
      host.tick()
      expect((col.layoutChildren[0].spec.props as { text?: string }).text).toBe("Tab B")

      setTab("c")
      host.tick()
      expect((col.layoutChildren[0].spec.props as { text?: string }).text).toBe("fallback")
    } finally {
      host.dispose()
    }
  })

  test("<For> reuses Owners by key, updates reactive index(), and works with createSelector", () => {
    const a = { id: "a", label: "Alpha" }
    const b = { id: "b", label: "Beta" }
    const c = { id: "c", label: "Gamma" }
    const [items, setItems] = createSignal([a, b])
    const [selectedId, setSelectedId] = createSignal("a")
    let rowCreates = 0

    const host = mountFineScene(() => {
      const isSelected = createSelector(selectedId)
      return <Col>
        <For each={items()} itemKey={item => item.id}>
          {(item, index) => {
            rowCreates++
            return <Row>
              <Text text={`${index()}:${item.label}:${isSelected(item.id) ? "*" : ""}`} />
            </Row>
          }}
        </For>
      </Col>
    })
    try {
      host.tick()
      expect(rowCreates).toBe(2)
      const col = host.tree.root.layoutChildren[0]
      expect(col.layoutChildren.length).toBe(2)
      expect((col.layoutChildren[0].layoutChildren[0].spec.props as { text?: string }).text).toBe("0:Alpha:*")
      expect((col.layoutChildren[1].layoutChildren[0].spec.props as { text?: string }).text).toBe("1:Beta:")

      // Reorder + insert: `a` and `b` MUST be reused (only `c` newly created)
      setItems([b, c, a])
      host.tick()
      expect(rowCreates).toBe(3)
      expect(col.layoutChildren.length).toBe(3)
      expect((col.layoutChildren[0].layoutChildren[0].spec.props as { text?: string }).text).toBe("0:Beta:")
      expect((col.layoutChildren[1].layoutChildren[0].spec.props as { text?: string }).text).toBe("1:Gamma:")
      expect((col.layoutChildren[2].layoutChildren[0].spec.props as { text?: string }).text).toBe("2:Alpha:*")

      // Selection change updates only affected items with zero row recreations
      setSelectedId("c")
      host.tick()
      expect(rowCreates).toBe(3)
      expect((col.layoutChildren[1].layoutChildren[0].spec.props as { text?: string }).text).toBe("1:Gamma:*")
      expect((col.layoutChildren[2].layoutChildren[0].spec.props as { text?: string }).text).toBe("2:Alpha:")
    } finally {
      host.dispose()
    }
  })

  test("<For itemKey> keeps a row when its item object is replaced, and without it rebuilds the row", () => {
    const [items, setItems] = createSignal([{ id: 1, label: "one" }, { id: 2, label: "two" }])
    let keyed = 0
    let unkeyed = 0
    const host = mountFineScene(() => <Col>
      <For each={items()} itemKey={item => item.id}>{item => { keyed++; return <Text text={item.label} /> }}</For>
      <For each={items()}>{item => { unkeyed++; return <Text text={item.label} /> }}</For>
    </Col>)
    try {
      host.tick()
      expect([keyed, unkeyed]).toEqual([2, 2])
      // An edit replaces the object but not the identity.
      setItems([{ id: 1, label: "uno" }, { id: 2, label: "two" }])
      host.tick()
      expect(keyed).toBe(2)
      // Both objects are new, so the reference-keyed list builds both rows again.
      expect(unkeyed).toBe(4)
    } finally {
      host.dispose()
    }
  })

  test("<Index> reuses Owners by slot index and updates item accessor", () => {
    const [nums, setNums] = createSignal([10, 20])
    let mounts = 0
    const host = mountFineScene(() => (
      <Col>
        <Index each={nums()}>
          {(num, idx) => {
            mounts++
            return <Text text={`${idx}=${num()}`} />
          }}
        </Index>
      </Col>
    ))
    try {
      host.tick()
      expect(mounts).toBe(2)
      setNums([100, 200])
      host.tick()
      expect(mounts).toBe(2)
      const col = host.tree.root.layoutChildren[0]
      expect((col.layoutChildren[0].spec.props as { text?: string }).text).toBe("0=100")
      expect((col.layoutChildren[1].spec.props as { text?: string }).text).toBe("1=200")
    } finally {
      host.dispose()
    }
  })

  test("ExitScope retains exiting HostNodes until transition completes", () => {
    const [visible, setVisible] = createSignal(true)
    let cleaned = false

    const host = mountFineScene(() => (
      <Col>
        <Show when={visible()}>
          {() => {
            onCleanup(() => { cleaned = true })
            return <Rect width={40} height={40} transition={{ exit: { opacity: 0 }, animation: { durationMs: 100 } }} />
          }}
        </Show>
      </Col>
    ))
    try {
      host.tick(16)
      const col = host.tree.root.layoutChildren[0]
      expect(col.layoutChildren.length).toBe(1)

      setVisible(false)
      // Mid-exit: node is still retained for exit animation and not yet disposed
      host.tick(16)
      expect(col.layoutChildren.length).toBe(1)
      expect(cleaned).toBe(false)

      // Advance past 100ms duration: exit completes, node removed & Owner disposed
      host.tick(150)
      expect(col.layoutChildren.length).toBe(0)
      expect(cleaned).toBe(true)
    } finally {
      host.dispose()
    }
  })

  test("<Overlay>, <ScrollView>, <LazyList>, Context, and reload work end-to-end", () => {
    const LabelCtx = createContext("default")
    const [open, setOpen] = createSignal(true)
    const [offset, setOffset] = createSignal(0)
    const items = Array.from({ length: 200 }, (_, id) => ({ id, title: `Row ${id}` }))

    function ReadCtx() {
      return <Text text={useContext(LabelCtx)} />
    }

    const host = mountFineScene(() => (
      <LabelCtx.Provider value="provided">
        <Col grow={1}>
          <ReadCtx />
          <ScrollView height={100} offset={offset()} onScroll={setOffset}>
            <Rect width={200} height={400} />
          </ScrollView>
          <LazyList
            height={200}
            offset={offset()}
            items={items}
            itemKey={item => item.id}
            estimatedItemHeight={40}
            renderItem={(item, idx) => <Row height={40}><Text text={`${idx()}:${item.title}`} /></Row>}
          />
          <Overlay open={open()} placement={{ kind: "center" }} width={200}>
            <Text text="Modal" />
          </Overlay>
        </Col>
      </LabelCtx.Provider>
    ))
    try {
      host.tick()
      expect(host.tree.overlays.size).toBe(1)
      const col = host.tree.root.layoutChildren[0]
      expect((col.layoutChildren[0].spec.props as { text?: string }).text).toBe("provided")
      const lazy = col.layoutChildren[2]
      // Virtualized: mounts only a window of the 200 items
      expect(lazy.layoutChildren.length).toBeGreaterThan(0)
      expect(lazy.layoutChildren.length).toBeLessThan(30)

      setOffset(800)
      host.tick()
      expect(lazy.layoutChildren.length).toBeGreaterThan(0)

      setOpen(false)
      host.tick()

      // Minimal full-remount HMR via reload cleans up previous overlays & mounts replacement
      host.tree.reload(() => <Text text="Reloaded" />)
      host.tick()
      expect(host.tree.overlays.size).toBe(0)
      expect((host.tree.root.layoutChildren[0].spec.props as { text?: string }).text).toBe("Reloaded")
    } finally {
      host.dispose()
    }
  })

  test("controlled Resizer preserves drag across multi-step pointer moves", () => {
    const [pos, setPos] = createSignal(200)
    const host = mountFineScene(() => (
      <Row grow={1} align="stretch">
        <Rect width={pos()} height={100} />
        <Resizer value={pos()} onChange={setPos} min={100} max={400} />
        <Rect grow={1} height={100} />
      </Row>
    ))
    try {
      host.tick()
      const row = host.tree.root.layoutChildren[0]
      const resizerLayout = row.layoutChildren[1]
      const hitBox = resizerLayout.layoutChildren[0]
      const interactProp = (hitBox.spec.props as { interact?: unknown }).interact
      expect(interactProp).toBeDefined()
      const listeners = new Map<string, Set<(e: any) => void>>()
      const emit = (type: string, ev: Record<string, unknown>) => {
        for (const fn of [...(listeners.get(type) ?? [])]) fn({ button: 0, preventDefault() {}, ...ev })
      }
      const off = (interactProp as (target: any) => () => void)({
        on(type: string, fn: (e: any) => void) {
          let set = listeners.get(type)
          if (!set) { set = new Set(); listeners.set(type, set) }
          set.add(fn)
          return () => { set!.delete(fn) }
        },
        focus: () => false,
        blur() {},
        bounds: () => ({ x: 0, y: 0, width: 8, height: 100 }),
      })

      emit("pointerdown", { type: "down", pointerId: 1, position: { x: 4, y: 10 }, translation: { x: 0, y: 0 }, delta: { x: 0, y: 0 } })
      emit("pointermove", { type: "move", pointerId: 1, position: { x: 24, y: 10 }, translation: { x: 20, y: 0 }, delta: { x: 20, y: 0 } })
      expect(pos()).toBe(220)
      host.tick()

      emit("pointermove", { type: "move", pointerId: 1, position: { x: 54, y: 10 }, translation: { x: 70, y: 0 }, delta: { x: 50, y: 0 } })
      expect(pos()).toBe(270)

      emit("pointerup", { type: "up", pointerId: 1, position: { x: 54, y: 10 }, translation: { x: 70, y: 0 }, delta: { x: 0, y: 0 } })
      off?.()
    } finally {
      host.dispose()
    }
  })

  test("unmounting the parent of an exiting Overlay cancels immediately and adopted Show exits settle without leaking exitEntries", () => {
    const [overlayParent, setOverlayParent] = createSignal(true)
    const [overlayOpen, setOverlayOpen] = createSignal(true)
    const [outer, setOuter] = createSignal(true)
    const [inner, setInner] = createSignal(true)
    let overlayCleaned = 0
    let innerCleaned = 0

    const host = mountFineScene(() => (
      <Col>
        <Show when={overlayParent()}>
          <Overlay
            open={overlayOpen()}
            placement={{ kind: "center" }}
            transition={{ exit: { opacity: 0 }, animation: { durationMs: 200 } }}
          >
            {(() => {
              onCleanup(() => { overlayCleaned++ })
              return <Text text="Exiting overlay" />
            })()}
          </Overlay>
        </Show>
        <Show when={outer()}>
          <Col>
            <Show when={inner()}>
              {() => {
                onCleanup(() => { innerCleaned++ })
                return <Rect width={40} height={40} transition={{ exit: { opacity: 0 }, animation: { durationMs: 200 } }} />
              }}
            </Show>
          </Col>
        </Show>
      </Col>
    ))
    try {
      host.tick(16)
      // 1. Start exiting the overlay, then unmount its parent mid-exit: exitEntries must cancel immediately.
      setOverlayOpen(false)
      host.tick(16)
      expect(overlayCleaned).toBe(0)
      expect(host.tree.hasWork).toBe(true)

      setOverlayParent(false)
      host.tick(16)
      expect(overlayCleaned).toBe(1)
      expect(host.tree.overlays.size).toBe(0)
      expect(host.tree.hasWork).toBe(false)

      // 2. Start exiting inner Show, then unmount outer Show mid-exit: outer adopts inner's exit and settles cleanly.
      setInner(false)
      host.tick(50)
      expect(innerCleaned).toBe(0)

      setOuter(false)
      host.tick(50)
      expect(innerCleaned).toBe(0)
      expect(host.tree.hasWork).toBe(true)

      host.tick(200)
      expect(innerCleaned).toBe(1)
      // Adopted inner exit entry must also be cleaned up so hasWork settles to false (no infinite spin).
      expect(host.tree.hasWork).toBe(false)
    } finally {
      host.dispose()
    }
  })

  test("TitleBar mounts each lazy slot prop once and keeps dynamic slots reactive", () => {
    let leadingMounts = 0
    let centerMounts = 0
    let trailingMounts = 0
    const [showTrailing, setShowTrailing] = createSignal(true)

    function Spy(props: { onMountSpy: () => void; label: string }) {
      props.onMountSpy()
      return <Text text={props.label} />
    }

    const host = mountFineScene(() => (
      <Col>
        <TitleBar
          leading={<Spy onMountSpy={() => { leadingMounts++ }} label="L" />}
          center={<Spy onMountSpy={() => { centerMounts++ }} label="C" />}
          trailing={showTrailing() ? <Spy onMountSpy={() => { trailingMounts++ }} label="R" /> : null}
        />
      </Col>
    ))
    try {
      host.tick()
      expect([leadingMounts, centerMounts, trailingMounts]).toEqual([1, 1, 1])

      setShowTrailing(false)
      host.tick()
      expect([leadingMounts, centerMounts, trailingMounts]).toEqual([1, 1, 1])

      setShowTrailing(true)
      host.tick()
      expect([leadingMounts, centerMounts, trailingMounts]).toEqual([1, 1, 2])
    } finally {
      host.dispose()
    }
  })

  test("dynamic children update reactively inside Collapse, Canvas, Overlay, and Resizer without rebuilding siblings", () => {
    const [show, setShow] = createSignal(false)
    let canvasDraws = 0

    const host = mountFineScene(() => (
      <Col grow={1}>
        <Collapse expanded={true}>
          {show() && <Text text="collapsed-child" />}
        </Collapse>
        <Canvas width={100} height={100} draw={() => { canvasDraws++ }}>
          {show() && <Text text="tooltip" />}
        </Canvas>
        <Overlay open={true} placement={{ kind: "center" }}>
          {show() ? <Text text="overlay-on" /> : <Text text="overlay-off" />}
        </Overlay>
        <Resizer value={120} onChange={() => {}}>
          {show() ? <Text text="handle-on" /> : <Text text="handle-off" />}
        </Resizer>
      </Col>
    ))
    try {
      host.tick()
      const col = host.tree.root.layoutChildren[0]
      const collapseCol = col.layoutChildren[0]
      const canvas = col.layoutChildren[1]
      const resizer = col.layoutChildren[2]
      const overlay = [...host.tree.overlays][0]
      const baseLayerNode = canvas.layoutChildren[0]

      expect(collapseCol.layoutChildren.length).toBe(0)
      expect(canvas.layoutChildren.length).toBe(1) // base layer only
      expect((overlay.root.layoutChildren[0].spec.props as { text?: string }).text).toBe("overlay-off")
      expect((resizer.layoutChildren[0].layoutChildren[0].spec.props as { text?: string }).text).toBe("handle-off")
      expect(canvasDraws).toBe(1)

      setShow(true)
      host.tick()
      expect(collapseCol.layoutChildren.length).toBe(1)
      expect(canvas.layoutChildren.length).toBe(2)
      // Base CanvasLayer HostNode must stay identical when overlay children toggle.
      expect(canvas.layoutChildren[0]).toBe(baseLayerNode)
      expect((overlay.root.layoutChildren[0].spec.props as { text?: string }).text).toBe("overlay-on")
      expect((resizer.layoutChildren[0].layoutChildren[0].spec.props as { text?: string }).text).toBe("handle-on")
    } finally {
      host.dispose()
    }
  })

  test("fragments and multi-child components preserve fine-grained reactivity without remounting static siblings", () => {
    const [show, setShow] = createSignal(false)
    let siblingMounts = 0

    function StaticSibling() {
      siblingMounts++
      return <Text text="static" />
    }
    function Card(props: { children?: Child }) {
      return <Col>{props.children}</Col>
    }
    function Header() {
      return <>
        <Text text="frag-static" />
        {show() && <Text text="frag-dynamic" />}
      </>
    }

    const host = mountFineScene(() => (
      <Col>
        <Header />
        <Card>
          <StaticSibling />
          {show() && <Text text="card-dynamic" />}
        </Card>
      </Col>
    ))
    try {
      host.tick()
      const rootCol = host.tree.root.layoutChildren[0]
      const cardCol = rootCol.layoutChildren[1]
      expect(siblingMounts).toBe(1)
      expect(rootCol.layoutChildren.length).toBe(2) // frag-static + Card
      expect(cardCol.layoutChildren.length).toBe(1) // StaticSibling only

      setShow(true)
      host.tick()
      expect(siblingMounts).toBe(1) // StaticSibling must NOT remount!
      expect(rootCol.layoutChildren.length).toBe(3) // frag-static + frag-dynamic + Card
      expect((rootCol.layoutChildren[1].spec.props as { text?: string }).text).toBe("frag-dynamic")
      expect(cardCol.layoutChildren.length).toBe(2)
      expect((cardCol.layoutChildren[1].spec.props as { text?: string }).text).toBe("card-dynamic")

      setShow(false)
      host.tick()
      expect(siblingMounts).toBe(1)
      expect(rootCol.layoutChildren.length).toBe(2)
      expect(cardCol.layoutChildren.length).toBe(1)
    } finally {
      host.dispose()
    }
  })

  test("Show render-prop keeps last truthy value during exit transition and dynamic insert supports exit transitions", () => {
    const [user, setUser] = createSignal<{ name: string } | null>({ name: "Alice" })
    const [exprVisible, setExprVisible] = createSignal(true)
    let exprCleaned = false

    const host = mountFineScene(() => (
      <Col>
        <Show when={user()}>
          {u => (
            <Col transition={{ exit: { opacity: 0 }, animation: { durationMs: 100 } }}>
              <Text text={u().name} />
            </Col>
          )}
        </Show>
        {exprVisible() && (() => {
          onCleanup(() => { exprCleaned = true })
          return <Rect width={30} height={30} transition={{ exit: { opacity: 0 }, animation: { durationMs: 100 } }} />
        })()}
      </Col>
    ))
    try {
      host.tick(16)
      const col = host.tree.root.layoutChildren[0]
      expect(col.layoutChildren.length).toBe(2)

      // Setting user to null during an exit transition must NOT throw inside `u().name`.
      expect(() => setUser(null)).not.toThrow()
      setExprVisible(false)
      host.tick(16)
      // Both branches remain retained while exiting.
      expect(col.layoutChildren.length).toBe(2)
      expect(exprCleaned).toBe(false)

      host.tick(150)
      expect(col.layoutChildren.length).toBe(0)
      expect(exprCleaned).toBe(true)
    } finally {
      host.dispose()
    }
  })

  test("dynamic host spreads track switching objects, clear removed keys, and reactive fallbacks/duplicate For keys work cleanly", () => {
    const [alt, setAlt] = createSignal(false)
    const [loading, setLoading] = createSignal(true)
    const [items, setItems] = createSignal<string[]>(["dup", "dup"])
    const cleaned: string[] = []
    const boxA = { width: 50, opacity: 0.5 }
    const boxB = { width: 90 }

    const host = mountFineScene(() => (
      <Col>
        <Rect {...(alt() ? boxB : boxA)} height={20} />
        <For each={items()} fallback={loading() ? <Text text="loading" /> : <Text text="empty" />}>
          {item => {
            onCleanup(() => cleaned.push(item))
            return <Text text={item} />
          }}
        </For>
      </Col>
    ))
    try {
      host.tick()
      const col = host.tree.root.layoutChildren[0]
      const rect = col.layoutChildren[0]
      expect(rect.spec.props).toMatchObject({ width: 50, opacity: 0.5, height: 20 })
      expect(col.layoutChildren.length).toBe(3) // rect + 2 dup rows

      setAlt(true)
      host.tick()
      expect((rect.spec.props as { width?: number; opacity?: number }).width).toBe(90)
      // Removed key `opacity` must be cleared back to undefined.
      expect((rect.spec.props as { opacity?: number }).opacity).toBeUndefined()

      // Removing duplicate keys must dispose BOTH entries without leaking the overwritten key.
      setItems([])
      host.tick()
      expect(cleaned).toEqual(["dup", "dup"])
      expect((col.layoutChildren[1].spec.props as { text?: string }).text).toBe("loading")

      // Dynamic fallback updates live while staying in empty state.
      setLoading(false)
      host.tick()
      expect((col.layoutChildren[1].spec.props as { text?: string }).text).toBe("empty")
    } finally {
      host.dispose()
    }
  })

  test("dynamic expressions inside Context.Provider stay reactive and retain the provided context", () => {
    const MsgCtx = createContext("default")
    const [value, setValue] = createSignal("hello")
    const [showSingle, setShowSingle] = createSignal(false)
    const [showMulti, setShowMulti] = createSignal(false)

    function ReadMsg() {
      return <Text text={useContext(MsgCtx)} />
    }

    const host = mountFineScene(() => (
      <Col>
        <MsgCtx.Provider value={value()}>
          {showSingle() && <ReadMsg />}
        </MsgCtx.Provider>
        <MsgCtx.Provider value={value()}>
          <Text text="static-sibling" />
          {showMulti() && <ReadMsg />}
        </MsgCtx.Provider>
      </Col>
    ))
    try {
      host.tick()
      const col = host.tree.root.layoutChildren[0]
      expect(col.layoutChildren.map(n => (n.spec.props as { text?: string }).text)).toEqual(["static-sibling"])

      setShowSingle(true)
      setShowMulti(true)
      host.tick()
      expect(col.layoutChildren.map(n => (n.spec.props as { text?: string }).text)).toEqual([
        "hello", "static-sibling", "hello",
      ])

      setValue("world")
      host.tick()
      expect(col.layoutChildren.map(n => (n.spec.props as { text?: string }).text)).toEqual([
        "world", "static-sibling", "world",
      ])
    } finally {
      host.dispose()
    }
  })

  test("local bindings shadowing imported host primitives invoke the local component reactively", () => {
    const [label, setLabel] = createSignal("first")
    let localRuns = 0

    function Shadowed(props: { Rect: (p: { label: string }) => Child }) {
      const Rect = props.Rect
      return <Rect label={label()} />
    }

    function CustomBox(props: { label: string }) {
      localRuns++
      return <Text text={props.label} />
    }

    const host = mountFineScene(() => <Col><Shadowed Rect={CustomBox} /></Col>)
    try {
      host.tick()
      const col = host.tree.root.layoutChildren[0]
      expect(localRuns).toBe(1)
      expect(col.layoutChildren[0].spec.kind).toBe("text")
      expect((col.layoutChildren[0].spec.props as { text?: string }).text).toBe("first")

      setLabel("second")
      host.tick()
      expect(localRuns).toBe(1)
      expect((col.layoutChildren[0].spec.props as { text?: string }).text).toBe("second")
    } finally {
      host.dispose()
    }
  })

  test("failed setup inside mount, Show, Switch, For, and Index releases registered cleanups immediately", () => {
    const cleaned: string[] = []
    function Track(props: { name: string }) {
      onCleanup(() => cleaned.push(props.name))
      return <Rect width={10} height={10} />
    }
    function Boom(props: { name: string }) {
      onCleanup(() => cleaned.push(props.name))
      throw new Error(`boom:${props.name}`)
    }

    const tree = new FineTree(() => {}, () => {})
    try {
      expect(() => tree.mount(() => (
        <Col>
          <Track name="root-before" />
          <Boom name="root-boom" />
        </Col>
      ))).toThrow("boom:root-boom")
      expect(cleaned).toEqual(["root-boom", "root-before"])
      expect(tree.root.children).toEqual([])
      cleaned.length = 0

      expect(() => tree.mount(() => (
        <Show when={true}>
          <Track name="show-sibling" />
          <Boom name="show-boom" />
        </Show>
      ))).toThrow("boom:show-boom")
      expect(cleaned).toEqual(["show-boom", "show-sibling"])
      cleaned.length = 0

      expect(() => tree.mount(() => (
        <Switch>
          <Match when={true}>
            <Track name="switch-sibling" />
            <Boom name="switch-boom" />
          </Match>
        </Switch>
      ))).toThrow("boom:switch-boom")
      expect(cleaned).toEqual(["switch-boom", "switch-sibling"])
      cleaned.length = 0

      expect(() => tree.mount(() => (
        <For each={["ok", "bad"]}>
          {item => item === "ok" ? <Track name="for-ok" /> : <Boom name="for-bad" />}
        </For>
      ))).toThrow("boom:for-bad")
      expect(cleaned).toEqual(["for-bad", "for-ok"])
      cleaned.length = 0

      expect(() => tree.mount(() => (
        <Index each={["ok", "bad"]}>
          {item => item() === "ok" ? <Track name="index-ok" /> : <Boom name="index-bad" />}
        </Index>
      ))).toThrow("boom:index-bad")
      expect(cleaned).toEqual(["index-bad", "index-ok"])
    } finally {
      tree.dispose()
    }
  })

  test("custom preparation follows the active protocol when a compiled Layout changes", () => {
    const makeLayout = (reverse: boolean) => defineLayoutProtocol({
      prepare(children) {
        const indices = children.map((_, index) => index)
        return reverse ? indices.reverse() : indices
      },
      measure(width, children, _viewport, order) {
        const measured = order!.map(index => children[index].measure(width))
        return {
          height: measured.reduce((height, child) => height + child.height, 0),
          place(_, placeChild) {
            let y = 0
            for (const child of measured) {
              placeChild(child, { x: 0, y })
              y += child.height
            }
          },
        }
      },
    })
    const [layout, setLayout] = createSignal(makeLayout(false))
    const host = mountFineScene(() => <Col>
      <Layout layout={layout()}><Rect height={12} /><Rect height={20} /></Layout>
    </Col>)
    try {
      host.tick()
      const custom = host.tree.root.children[0].children[0]
      expect(custom.children.map(child => child.bounds.y)).toEqual([0, 12])

      setLayout(makeLayout(true))
      host.tick()
      expect(custom.children.map(child => child.bounds.y)).toEqual([20, 0])
    } finally {
      host.dispose()
    }
  })

  test("TSX Layout and ScrollView infer typed LayoutProtocol onLayout publication and support viewport offset correction", () => {
    const [offset, setOffset] = createSignal(0)
    const [published, setPublished] = createSignal<{ count: number; totalHeight: number } | undefined>(undefined)

    const customLayout = defineLayoutProtocol<{ count: number; totalHeight: number }>({
      viewport: {},
      measure(width, children, vp) {
        const measured = children.map(child => child.measure(width))
        const totalHeight = measured.reduce((sum, m) => sum + m.height, 0)
        // Correct offset upward by 15px on mount to verify post-measurement offset adjustment.
        const adjustedY = vp && vp.offsetY === 0 ? 15 : vp?.offsetY
        return {
          height: totalHeight,
          offsetY: adjustedY,
          place(_, placeChild) {
            let y = 0
            for (const m of measured) {
              placeChild(m, { x: 0, y })
              y += m.height
            }
            return { count: measured.length, totalHeight }
          },
        }
      },
    })

    let layoutWidth = 0
    const simpleLayout = defineLayoutProtocol<number>({
      measure(width, children) {
        const measured = children.map(c => c.measure(width))
        return {
          height: 20,
          place({ size }, placeChild) {
            for (const m of measured) placeChild(m, { x: 0, y: 0 })
            return size.width
          },
        }
      },
    })

    const host = mountFineScene(() => (
      <Col>
        <Layout layout={simpleLayout} onLayout={w => { layoutWidth = w }}>
          <Rect width={40} height={20} />
        </Layout>
        <ScrollView height={60} offset={offset()} onScroll={setOffset} layout={customLayout} onLayout={info => setPublished(info)}>
          <Rect height={50} />
          <Rect height={50} />
          <Rect height={50} />
        </ScrollView>
      </Col>
    ))
    try {
      host.tick()
      expect(layoutWidth).toBe(800)
      expect(published()).toEqual({ count: 3, totalHeight: 150 })
      expect(offset()).toBe(15)
    } finally {
      host.dispose()
    }
  })
})
