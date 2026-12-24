/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import {
  Canvas, Col, Collapse, ErrorBoundary, For, Grid, GridCell, Index, LazyList, Match, Overlay, Rect, Resizer, Show, Switch, Text, TitleBar,
  batch, createContext, createOverlayAnchor, createSignal, onCleanup, signal, useContext, type Child, type EffectSpec,
} from "@sunglint/ui"
import { append, createHost, setHostProp } from "@sunglint/ui/compiler-runtime"
import { createLayout, FineTree, type HostNode } from "@sunglint/ui/host"
import { viewportLayoutOf } from "../src/layout/protocol"
import { mountScene, noText, random } from "./harness"

function lists<T>(alphabet: T[], maxLength: number): T[][] {
  const result: T[][] = [[]]
  for (let i = 0; i < result.length; i++) {
    if (result[i].length < maxLength) {
      for (const value of alphabet) result.push([...result[i], value])
    }
  }
  return result
}

test("keyed reconciliation agrees with a first-occurrence identity model for every pair of short lists", () => {
  const inputs = lists([0, 1], 3)
  for (const before of inputs) for (const after of inputs) {
    const tree = new FineTree()
    const [items, setItems] = createSignal(before)
    const released: number[] = []
    let token = 0
    try {
      tree.mount(() => <For each={items()}>{(value, index) => {
        const id = ++token
        onCleanup(() => released.push(id))
        return <Rect id={String(id)} width={index()} height={value} />
      }}</For>)
      const old = tree.root.children.slice()
      setItems(after.slice())
      expect(tree.root.children.map(n => n.spec.props.height)).toEqual(after)
      const retained = new Set<number>()
      after.forEach((key, i) => {
        const node = tree.root.children[i]
        expect(node.owner).toBe(tree.root)
        expect(node.spec.props.width).toBe(i)
        const first = before.indexOf(key)
        if (after.indexOf(key) === i && first >= 0) {
          retained.add(first)
          expect(node).toBe(old[first])
        } else expect(old.includes(node)).toBe(false)
      })
      expect(released).toEqual(old.flatMap((n, i) => retained.has(i) ? [] : [Number(n.spec.props.id)]))
    } finally {
      tree.dispose()
    }
    expect(released.slice().sort((a, b) => a - b)).toEqual(Array.from({ length: token }, (_, i) => i + 1))
  }
})

test("failed list preparation preserves the published rows, values, indices and owners, including fallback", () => {
  for (const kind of ["keyed", "index"] as const) for (let seed = 1; seed <= 24; seed++) {
    const randomValue = random(seed)
    const old = seed % 4 === 0 ? [] : Array.from({ length: 2 + Math.floor(randomValue() * 6) }, (_, i) => i)
    const tree = new FineTree()
    const [items, setItems] = createSignal(old)
    let fallbacks = 0
    const live = new Map<number, () => readonly [number, number]>()
    let token = 0
    function row(value: () => number, index: () => number): Child {
      const id = ++token
      live.set(id, () => [value(), index()])
      onCleanup(() => { live.delete(id) })
      if (value() === -1) throw new Error("failed row")
      return <Rect id={String(id)} width={index()} height={value()} />
    }
    function fallback(): Child {
      fallbacks++
      onCleanup(() => { fallbacks-- })
      return <Rect id="empty" />
    }
    try {
      tree.mount(() => kind === "keyed"
        ? <For each={items()} fallback={fallback()}>{(v, i) => row(() => v, i)}</For>
        : <Index each={items()} fallback={fallback()}>{(v, i) => row(v, () => i)}</Index>)
      const read = () => Array.from(live, ([id, get]) => [id, ...get()])
      const saved = read()
      const previous = tree.root.children.slice()
      expect(() => setItems([...old.slice().reverse(), 20, -1])).toThrow("failed row")
      expect({ kind, seed, values: read() }).toEqual({ kind, seed, values: saved })
      expect(fallbacks).toBe(old.length ? 0 : 1)
      expect(tree.root.children.length).toBe(previous.length)
      previous.forEach((node, i) => expect(tree.root.children[i]).toBe(node))
      setItems([9, 8])
      expect(tree.root.children.map(n => n.spec.props.height)).toEqual([9, 8])
      expect(live.size).toBe(2)
    } finally {
      tree.dispose()
    }
    expect(live.size).toBe(0)
    expect(fallbacks).toBe(0)
  }
})

test("restoring an ancestor preserves each descendant's independent exit until its owner is released", () => {
  for (const parentKind of ["show", "overlay"] as const) for (const mode of ["sync", "wait", "popLayout"] as const) {
    for (const restoreAt of [0, 7, 27]) {
      const [outer, setOuter] = createSignal(true)
      const [inner, setInner] = createSignal(true)
      let cleaned = 0
      let completed = 0
      const content = () => <Col><Show when={inner()} transition={{
        exit: { opacity: 0 }, animation: { durationMs: 60 }, onExitComplete: () => { completed++ },
      }}>{() => {
        onCleanup(() => { cleaned++ })
        return <Rect width={20} height={20} />
      }}</Show></Col>
      const mounted = mountScene(() => parentKind === "show"
        ? <Show when={outer()} mode={mode}>{content}</Show>
        : <Overlay open={outer()} placement="center">{content()}</Overlay>)
      try {
        mounted.tick()
        setInner(false)
        mounted.tick(1)
        setOuter(false)
        mounted.tick(restoreAt)
        setOuter(true)
        mounted.tick(1)
        mounted.tick(100)
        mounted.tick(100)
        expect({ parentKind, mode, restoreAt, cleaned, completed, work: mounted.tree.hasWork })
          .toEqual({ parentKind, mode, restoreAt, cleaned: 1, completed: 1, work: false })
      } finally {
        mounted.dispose()
      }
    }
  }
})

test("whole-style, field binding and fresh mount agree on the backdrop of a box host", () => {
  const [effect, setEffect] = createSignal<EffectSpec | undefined>()
  const full = mountScene(() => <Rect width={40} height={20} style={{ ...{ backdropEffect: effect() } }} />)
  const field = mountScene(() => <Rect width={40} height={20} style={{ backdropEffect: effect() }} />)
  const sigmas = (scene: typeof full) => scene.lastFrame?.batches.flatMap(b => b.backdrop ? [b.backdrop.sigma] : []) ?? []
  const next = random(17)
  try {
    full.tick()
    field.tick()
    for (let step = 0; step < 32; step++) {
      const blur = Math.floor(next() * 16)
      const value: EffectSpec | undefined = step % 4 === 3 ? undefined : { name: "glass", params: { blur, rim: next() } }
      setEffect(value)
      full.tick()
      field.tick()
      const cold = mountScene(() => <Rect width={40} height={20} style={{ backdropEffect: value }} />)
      try {
        cold.tick()
        expect(sigmas(cold)).toEqual(value ? [blur] : [])
        expect(sigmas(full)).toEqual(sigmas(cold))
        expect(sigmas(field)).toEqual(sigmas(cold))
      } finally { cold.dispose() }
    }
  } finally {
    field.dispose()
    full.dispose()
  }
})

test("incremental column reflow publishes the same intrinsic sizes, wrapping and boxes as an independent full layout", () => {
  for (let seed = 1; seed <= 48; seed++) {
    const next = random(seed)
    const align = (["center", "start", "end", "stretch"] as const)[seed % 4]
    const [label, setLabel] = createSignal("xx")
    const [lines, setLines] = createSignal(1)
    const pad = Math.floor(next() * 6)
    const width = 80 + Math.floor(next() * 80)
    const fixed = seed % 3 === 0
    const grid = seed % 3 === 1
    const anchor = seed % 5 === 0 ? createOverlayAnchor() : undefined
    const text = () => <Text text={label()} maxLines={lines()} anchorRef={anchor}
      opacity={seed % 7 === 0 ? 0.5 : 1} lineHeight={14} />
    const content = () => grid
      ? <Grid columns={[width]} align={align}><GridCell padding={pad} align={align}>{text()}</GridCell></Grid>
      : <Col width={fixed ? width : undefined} padding={pad} align={align} justify="center">
          <Rect width={64} height={12} />{text()}<Rect height={9} />
        </Col>
    const fast = mountScene(content)
    const full = mountScene(content)
    function snapshot(node: HostNode): unknown {
      return [node.idealWidth, node.measuredWidth, node.measuredHeight, node.bounds, node.textCache?.wrapped,
        node.layoutChildren.map(snapshot)]
    }
    try {
      fast.tick()
      full.tick()
      for (let step = 0; step < 12; step++) {
        batch(() => {
          setLabel("x".repeat(1 + Math.floor(next() * 36)))
          setLines(1 + Math.floor(next() * 3))
        })
        full.tree.invalidateLayout()
        fast.tick()
        full.tick()
        expect({ seed, step, tree: snapshot(fast.tree.root) }).toEqual({ seed, step, tree: snapshot(full.tree.root) })
      }
    } finally {
      full.dispose()
      fast.dispose()
    }
  }
})

test("a removed or reconfigured exit track releases all of its pending scopes", () => {
  for (const duration of [12, 40, 110]) for (const presentation of [false, true]) {
    const [open, setOpen] = createSignal(true)
    const [enabled, setEnabled] = createSignal(true)
    let released = 0
    const mounted = mountScene(() => <Show when={open()}>{() => {
      onCleanup(() => { released++ })
      return <Rect width={30} height={20} opacity={presentation ? signal(0.8) : 1}
        transition={enabled() ? { exit: { opacity: 0 }, animation: { durationMs: duration } } : undefined} />
    }}</Show>)
    try {
      mounted.tick()
      setOpen(false)
      mounted.tick(1)
      setEnabled(false)
      mounted.tick(1)
      mounted.tick(duration * 2)
      expect(mounted.tree.root.children).toHaveLength(0)
      expect(released).toBe(1)
      expect(mounted.tree.hasWork).toBe(false)
    } finally { mounted.dispose() }
  }
})

test("a virtual window retains one indexed host per logical row across empty and multi-root output", () => {
  for (let seed = 1; seed <= 16; seed++) {
    const rand = random(seed)
    const items = [0, 1, 2, 3]
    const [counts, setCounts] = createSignal([0, 2, 1, 3])
    const [axis, setAxis] = createSignal<"vertical" | "horizontal">("vertical")
    let setups = 0
    let cleanups = 0
    const mounted = mountScene(() => <LazyList items={items} itemKey={item => item} axis={axis()}
      width={300} height={240} overscan={300} estimatedItemHeight={12} estimatedItemWidth={12}
      renderItem={item => {
        setups++
        onCleanup(() => { cleanups++ })
        return () => Array.from({ length: counts()[item] }, (_, i) => <Rect id={item * 10 + i} width={13} height={11} />)
      }} />)
    try {
      const list = mounted.tree.root.children[0]
      mounted.tick()
      const hosts = list.children.slice()
      for (let step = 0; step < 8; step++) {
        expect(list.children.length).toBe(items.length)
        for (let i = 0; i < items.length; i++) {
          const host = list.children[i]
          expect(host).toBe(hosts[i])
          expect(viewportLayoutOf(list)?.items?.itemKey(host)).toBe(i)
          expect(host.children.map(n => n.spec.props.id)).toEqual(Array.from({ length: counts()[i] }, (_, j) => i * 10 + j))
          const expectedStart = counts().slice(0, i).reduce((sum, n) => sum + n, 0) * (axis() === "vertical" ? 11 : 13)
          expect(axis() === "vertical" ? host.bounds.y : host.bounds.x).toBe(expectedStart)
        }
        expect(setups).toBe(items.length)
        setCounts(items.map(() => Math.floor(rand() * 4)))
        setAxis(step % 2 ? "vertical" : "horizontal")
        mounted.tick()
      }
    } finally { mounted.dispose() }
    expect(cleanups).toBe(setups)
  }
})

test("retained keyed exits project in old order before their next surviving sibling in either layout mode", () => {
  const inputs = lists([0, 1], 3)
  for (const mode of ["sync", "popLayout"] as const) for (const old of inputs) for (const next of inputs) {
    const [items, setItems] = createSignal(old)
    const tree = new FineTree()
    let sequence = 0
    let released = 0
    try {
      tree.mount(() => <For each={items()} mode={mode} transition={{ exit: { opacity: 0 }, animation: { durationMs: 12 } }}>
        {() => {
          onCleanup(() => { released++ })
          return <Rect id={++sequence} />
        }}
      </For>)
      const previous = tree.root.children.slice()
      const live = next.map((key, i) => next.indexOf(key) === i ? previous[old.indexOf(key)] : undefined)
      const removed = previous.filter(n => !live.includes(n))
      const buckets = Array.from({ length: next.length + 1 }, () => [] as HostNode[])
      for (const row of removed) {
        const at = previous.indexOf(row)
        const anchor = previous.slice(at + 1).find(n => live.includes(n))
        buckets[anchor ? live.indexOf(anchor) : Math.min(at, next.length)].push(row)
      }
      setItems(next.slice())
      const incoming = tree.root.children.filter(node => !node.exiting)
      expect(incoming.length).toBe(next.length)
      const expected = buckets.flatMap((out, i) => i < incoming.length ? [...out, incoming[i]] : out)
      const ids = (nodes: readonly HostNode[]) => nodes.map(node => node.spec.props.id)
      expect(ids(tree.root.children)).toEqual(ids(expected))
      expect(ids(tree.root.layoutChildren)).toEqual(ids(mode === "popLayout" ? incoming : expected))
      tree.updateTransitions(0)
      tree.updateTransitions(14)
      expect(ids(tree.root.children)).toEqual(ids(incoming))
      expect(released).toBe(removed.length)
    } finally { tree.dispose() }
    expect(released).toBe(sequence)
  }
})

test("compiled fragments, providers, composite slots and dynamic spreads project the current inputs", () => {
  const context = createContext("outside")
  for (let seed = 1; seed <= 12; seed++) {
    const rand = random(seed)
    const bits = Array.from({ length: 7 }, () => createSignal(false))
    const [width, setWidth] = createSignal<number | undefined>(10)
    const live = new Set<string>()
    let staticMounts = 0
    function marker(name: string): Child {
      expect(useContext(context)).toBe("inside")
      expect(live.has(name)).toBe(false)
      live.add(name)
      onCleanup(() => { live.delete(name) })
      return <Text id={name} text={name} />
    }
    const tags = ["leading", "center", "trailing", "canvas", "overlay", "handle", "collapse"]
    const show = (bit: number) => bits[bit][0]()
    const mounted = mountScene(() =>
      <context.Provider value="inside">
        <Col>
          {(() => { staticMounts++; return <Rect id="spread" {...(width() === undefined ? {} : { width: width() })} /> })()}
          <TitleBar leading={show(0) && marker(tags[0])} center={show(1) && marker(tags[1])}
            trailing={show(2) && marker(tags[2])} />
          <Canvas width={60} height={40} draw={() => {}}>{show(3) && marker(tags[3])}</Canvas>
          <Overlay open placement="center">{show(4) && marker(tags[4])}</Overlay>
          <Resizer value={30} onChange={() => {}}>{show(5) && marker(tags[5])}</Resizer>
          <Collapse expanded>{<>{show(6) && marker(tags[6])}</>}</Collapse>
        </Col>
      </context.Provider>)
    try {
      mounted.tick()
      const spread = mounted.tree.root.children[0].children[0]
      for (let step = 0; step < 16; step++) {
        const value = Math.floor(rand() * 128)
        batch(() => bits.forEach(([, set], bit) => set((value & (1 << bit)) !== 0)))
        setWidth(rand() < 0.5 ? undefined : Math.floor(rand() * 64))
        mounted.tick()
        const expected = tags.filter((_, bit) => (value & (1 << bit)) !== 0).sort()
        const found: string[] = []
        function visit(node: HostNode): void {
          const id = node.spec.props.id
          if (typeof id === "string" && tags.includes(id)) found.push(id)
          for (const child of node.children) visit(child)
        }
        visit(mounted.tree.root)
        for (const overlay of mounted.tree.overlays) visit(overlay.root)
        expect(found.sort()).toEqual(expected)
        expect([...live].sort()).toEqual(expected)
        expect(spread.spec.props.width).toBe(width())
        expect(staticMounts).toBe(1)
      }
    } finally { mounted.dispose() }
    expect(live.size).toBe(0)
  }
})

test("a controlled divider reports the clamped translation from pointer down across intervening frames", () => {
  for (const axis of ["horizontal", "vertical"] as const) for (const edge of ["start", "end"] as const) {
    const rand = random(137)
    const [value, setValue] = createSignal(90)
    const mounted = mountScene(() => <Resizer axis={axis} edge={edge} value={value()} onChange={setValue} min={30} max={150} />)
    try {
      mounted.tick()
      const hit = mounted.tree.root.children[0].children[0]
      const sub = (hit.spec.props as { interact: (target: any) => () => void }).interact
      const listeners = new Map<string, Set<(e: any) => void>>()
      const off = sub({
        on(type: string, fn: (e: any) => void) {
          let set = listeners.get(type)
          if (!set) { set = new Set(); listeners.set(type, set) }
          set.add(fn)
          return () => { set!.delete(fn) }
        },
        focus: () => false,
        blur() {},
        bounds: () => ({ x: 0, y: 0, width: 8, height: 8 }),
      })
      const point = (delta: number) => axis === "horizontal" ? { x: delta, y: 0 } : { x: 0, y: delta }
      let last = 0
      function send(type: "down" | "move" | "up", translation: number): void {
        const eventType = type === "down" ? "pointerdown" : type === "move" ? "pointermove" : "pointerup"
        for (const fn of [...(listeners.get(eventType) ?? [])]) {
          fn({ type, button: 0, pointerId: 7, position: point(translation), translation: point(translation), delta: point(translation - last), preventDefault() {} })
        }
        last = translation
      }
      send("down", 0)
      for (let i = 0; i < 40; i++) {
        const translation = Math.floor(rand() * 200) - 100
        send("move", translation)
        expect(value()).toBe(Math.max(30, Math.min(150, 90 + translation * (edge === "start" ? 1 : -1))))
        mounted.tick()
      }
      send("up", last)
      off?.()
    } finally { mounted.dispose() }
  }
})

test("waiting branches publish only the last requested selection and keep the exiting value readable", () => {
  for (const kind of ["show", "switch"] as const) for (let seed = 1; seed <= 24; seed++) {
    const rand = random(seed)
    const [selected, select] = createSignal(1)
    const trace: number[] = []
    const released: number[] = []
    const transition = { exit: { opacity: 0 }, animation: { durationMs: 100 } }
    const render = (value: () => number): Child => {
      const initial = value()
      trace.push(initial)
      onCleanup(() => released.push(initial))
      return <Rect id={initial} width={value()} />
    }
    const mounted = mountScene(() => kind === "show"
      ? <Show when={selected()} keyed mode="wait" transition={transition}>{render}</Show>
      : <Switch mode="wait" transition={transition}>
          {[1, 2, 3, 4].map(id => <Match when={selected() === id && id}>{render}</Match>)}
        </Switch>)
    try {
      mounted.tick()
      let last = 2
      select(last)
      mounted.tick(1)
      for (let step = 0; step < 7; step++) {
        last = 2 + Math.floor(rand() * 3)
        select(last)
        mounted.tick(3)
        expect(trace).toEqual([1])
        expect(released).toEqual([])
        expect(mounted.tree.root.children.map(node => node.spec.props.width)).toEqual([1])
      }
      mounted.tick(120)
      expect(trace).toEqual([1, last])
      expect(released).toEqual([1])
      expect(mounted.tree.root.children.map(node => node.spec.props.width)).toEqual([last])
    } finally { mounted.dispose() }
    expect(released).toEqual(trace)
  }
})

test("a failed virtual window releases staged rows and keeps the previous window available for retry", () => {
  for (let size = 2; size <= 8; size++) {
    const initial = Array.from({ length: size }, (_, i) => i)
    const [items, setItems] = createSignal(initial)
    const active = new Map<number, () => number>()
    const tree = new FineTree()
    tree.mount(() => <LazyList items={items()} itemKey={id => id} estimatedItemHeight={12} renderItem={(id, index) => {
      if (id === -1) throw new Error("bad window row")
      active.set(id, index)
      onCleanup(() => { active.delete(id) })
      return <Rect id={id} width={16} height={12} />
    }} />)
    const list = tree.root.children[0]
    list.bounds = { x: 0, y: 0, width: 80, height: 300 }
    function layout() {
      createLayout(0, undefined, noText).layoutViewport(list, {
        offset: 0, offsetX: 0, preserveOffset: false, followEnd: false, retain: [],
      })
    }
    try {
      layout()
      const before = list.children.slice()
      setItems([...initial.slice().reverse(), 20, -1])
      expect(layout).toThrow("bad window row")
      expect([...active.keys()]).toEqual(initial)
      before.forEach((node, i) => {
        expect(list.children[i]).toBe(node)
        expect(active.get(initial[i])!()).toBe(i)
      })
      setItems([20, ...initial.slice().reverse()])
      layout()
      expect(list.children.map(node => node.spec.props.id)).toEqual(items())
      items().forEach((id, i) => expect(active.get(id)!()).toBe(i))
    } finally { tree.dispose() }
    expect(active.size).toBe(0)
  }
})

test("changing wrapped text repaints its new lines when parent constraints keep the allocation fixed", () => {
  for (const width of [24, 40, 64]) {
    const [label, setLabel] = createSignal("aaa")
    const mounted = mountScene(() => <Col width={width} height={12} clip><Text text={label()} lineHeight={12} /></Col>)
    try {
      mounted.tick()
      const text = mounted.tree.root.children[0].children[0]
      const start = { ...text.bounds }
      for (const count of [13, 4, 28, 1]) {
        const before = mounted.lastFrame?.batches.map(batch => batch.texture)
        setLabel(String.fromCharCode(65 + count).repeat(count))
        mounted.tick()
        expect(text.bounds).toEqual(start)
        expect(text.textCache?.wrapped?.lines.map(l => l.text).join("")).toBe(label())
        expect(mounted.lastFrame?.batches.map(batch => batch.texture)).not.toEqual(before)
      }
    } finally { mounted.dispose() }
  }
})

test("creation and mutation enforce the same text and grid domains and reject invalid values before changing the host", () => {
  for (const value of [undefined, -1, 0, 0.5, 1, 4, Infinity, -Infinity, NaN, 2 ** 53]) {
    for (const [kind, key] of [["text", "maxLines"], ["paragraph", "maxLines"], ["grid-cell", "columnSpan"], ["grid-cell", "rowSpan"]] as const) {
      const tree = new FineTree()
      const initial = kind === "text" ? { text: "label" } : kind === "paragraph" ? { runs: [{ text: "label" }] } : {}
      const accepted = value === undefined || (Number.isSafeInteger(value) && value > 0) || (key === "maxLines" && value === Infinity)
      try {
        tree.mount(() => createHost(kind, { ...initial, [key]: 2 }))
        const node = tree.root.children[0]
        const write = () => setHostProp(node, key, value, tree)
        if (accepted) {
          write()
          expect(Reflect.get(node.spec.props, key)).toBe(value)
          tree.mount(() => createHost(kind, { ...initial, [key]: value }))
          expect(Reflect.get(tree.root.children[0].spec.props, key)).toBe(value)
        } else {
          expect(write).toThrow(RangeError)
          expect(Reflect.get(node.spec.props, key)).toBe(2)
          expect(() => tree.mount(() => createHost(kind, { ...initial, [key]: value }))).toThrow(RangeError)
        }
      } finally { tree.dispose() }
    }
  }
})

test("key reuse follows Map equality for primitive and reference keys through successive edits", () => {
  const pool = [NaN, -0, 0, undefined, false, "", {}, {}]
  for (let seed = 1; seed <= 24; seed++) {
    const rand = random(seed)
    const [values, setValues] = createSignal(pool)
    const tree = new FineTree()
    const owners = new Set<number>()
    let nextId = 0
    try {
      tree.mount(() => <For each={values()}>{(_, index) => {
        const id = ++nextId
        owners.add(id)
        onCleanup(() => { expect(owners.delete(id)).toBe(true) })
        return <Rect id={id} width={index()} />
      }}</For>)
      for (let step = 0; step < 12; step++) {
        const previous = new Map<unknown, HostNode>()
        values().forEach((key, i) => { if (!previous.has(key)) previous.set(key, tree.root.children[i]) })
        const next = Array.from({ length: Math.floor(rand() * 12) }, () => pool[Math.floor(rand() * pool.length)])
        const oldId = nextId
        const seen = new Set<unknown>()
        setValues(next)
        next.forEach((key, i) => {
          const node = tree.root.children[i]
          if (previous.has(key) && !seen.has(key)) expect(node).toBe(previous.get(key)!)
          else expect(Number(node.spec.props.id)).toBeGreaterThan(oldId)
          seen.add(key)
          expect(node.spec.props.width).toBe(i)
        })
        expect(tree.root.children.map(n => n.spec.props.id).sort()).toEqual([...owners].sort())
      }
    } finally { tree.dispose() }
    expect(owners.size).toBe(0)
  }
})

test("every failed boundary attempt releases its partial owners and retries preserve the surrounding hosts", () => {
  for (let seed = 1; seed <= 16; seed++) {
    const rand = random(seed)
    const width = 1 + Math.floor(rand() * 6)
    const tree = new FineTree()
    const live = new Set<number>()
    let failure = 0
    let reset: (() => void) | undefined
    let reported = 0
    function item(i: number) {
      expect(live.has(i)).toBe(false)
      live.add(i)
      onCleanup(() => { expect(live.delete(i)).toBe(true) })
      if (i === failure) throw new Error("row failed")
      return <Rect id={i} />
    }
    try {
      tree.mount(() => <Col>
        <Rect id="before" />
        <ErrorBoundary onError={() => { reported++ }} fallback={(_, retry) => {
          reset = retry
          return <Text id="fallback" text="reload" />
        }}>{Array.from({ length: width }, (_, i) => item(i))}</ErrorBoundary>
        <Rect id="after" />
      </Col>)
      const parent = tree.root.children[0]
      const [before, , after] = parent.children
      for (let step = 0; step < 8; step++) {
        expect(parent.children.map(n => n.spec.props.id)).toEqual(["before", "fallback", "after"])
        expect(parent.children[0]).toBe(before)
        expect(parent.children.at(-1)).toBe(after)
        expect(reported).toBe(step + 1)
        expect(live.size).toBe(0)
        failure = step === 7 ? -1 : Math.floor(rand() * width)
        reset!()
      }
      const ids = Array.from({ length: width }, (_, i) => i)
      expect(parent.children.map(n => n.spec.props.id)).toEqual(["before", ...ids, "after"])
      expect([...live]).toEqual(ids)
    } finally { tree.dispose() }
    expect(live.size).toBe(0)
  }
})

test("simultaneous exits publish each unobserved parent's child order once", () => {
  for (const kind of ["keyed", "pop", "indexed"] as const) for (const count of [8, 19, 64]) {
    const initial = Array.from({ length: count }, (_, i) => i)
    const [items, setItems] = createSignal(initial)
    const tree = new FineTree()
    let released = 0
    const transition = { exit: { opacity: 0 }, animation: { durationMs: 10 } }
    function row(id: number) {
      onCleanup(() => { released++ })
      return <Rect id={id} transition={transition} />
    }
    try {
      tree.mount(() => <Col>
        <Rect id="header" />
        {kind === "indexed" ? <Index each={items()}>{v => row(v())}</Index>
          : <For each={items()} mode={kind === "pop" ? "popLayout" : "sync"}>{row}</For>}
        <Rect id="footer" />
      </Col>)
      const parent = tree.root.children[0]
      const header = parent.children[0]
      setItems([0])
      tree.updateTransitions(0)
      // Every real re-projection visits this unaffected sibling. Count visits independently of elapsed time.
      let visits = 0
      let owner = header.owner
      Object.defineProperty(header, "owner", {
        configurable: true, get() { return owner }, set(value) { visits++; owner = value },
      })
      tree.updateTransitions(11)
      expect(parent.children.map(n => n.spec.props.id)).toEqual(["header", 0, "footer"])
      expect(parent.layoutChildren).toBe(parent.children)
      expect(parent.paintChildren).toBeUndefined()
      expect(released).toBe(count - 1)
      expect(visits).toBeLessThanOrEqual(1)
    } finally { tree.dispose() }
    expect(released).toBe(count)
  }
})

test("cleanup and completion hooks see their own removal and preserve earlier host snapshots", () => {
  for (const kind of ["keyed", "pop", "indexed"] as const) for (let seed = 1; seed <= 18; seed++) {
    const rand = random(seed)
    const initial = Array.from({ length: 3 + Math.floor(rand() * 12) }, (_, i) => i)
    const duration = initial.map(() => 10 + 10 * Math.floor(rand() * 3))
    const [items, setItems] = createSignal(initial)
    const tree = new FineTree()
    let parent!: HostNode
    let expected: HostNode[] = []
    let live: Set<HostNode>
    const history: { nodes: HostNode[]; ids: unknown[] }[] = []
    const cleaned: number[] = []
    const completed: number[] = []
    let observing = false
    const ids = (nodes: HostNode[]) => nodes.map(n => n.spec.props.id)
    function observe() {
      const layout = kind === "pop" ? expected.filter(n => live.has(n)) : expected
      const read = ["children", "paintChildren", "layoutChildren"] as const
      void parent[read[Math.floor(rand() * 3)]]
      expect(ids(parent.children)).toEqual(ids(expected))
      expect(ids(parent.layoutChildren)).toEqual(ids(layout))
      expect(parent.paintChildren).toBe(kind === "pop" && layout.length < expected.length ? parent.children : undefined)
      history.push({ nodes: parent.children, ids: ids(expected) })
    }
    const row = (id: number) => {
      onCleanup(() => {
        if (!observing) return
        expected = expected.filter(n => n.spec.props.id !== id)
        cleaned.push(id)
        observe()
      })
      return <Rect id={id} transition={{
        exit: { opacity: 0 }, animation: { durationMs: duration[id] },
        onExitComplete() { if (observing) { completed.push(id); observe() } },
      }} />
    }
    try {
      tree.mount(() => <Col>{kind === "indexed" ? <Index each={items()}>{v => row(v())}</Index>
        : <For each={items()} mode={kind === "pop" ? "popLayout" : "sync"}>{row}</For>}</Col>)
      parent = tree.root.children[0]
      const next = kind === "indexed" ? initial.slice(0, 2) : initial.filter(id => id === 0 || rand() < 0.25).reverse()
      setItems(next)
      tree.updateTransitions(0)
      expected = parent.children.slice()
      live = new Set(expected.filter(n => !n.exiting))
      observing = true
      for (const time of [11, 21, 31]) tree.updateTransitions(time)
      expect(completed).toEqual(cleaned)
      expect(cleaned.length).toBe(initial.length - next.length)
      expect(ids(parent.children)).toEqual(next)
      for (const old of history) expect(ids(old.nodes)).toEqual(old.ids)
    } finally { observing = false; tree.dispose() }
  }
})

test("an exit callback can replace the same list or reload the tree during settlement", () => {
  for (const action of ["append", "reload", "throw"] as const) {
    const [items, setItems] = createSignal([0, 1, 2, 3])
    const tree = new FineTree()
    let survivor!: HostNode
    const cleaned: number[] = []
    const ids = () => tree.root.children.map(n => n.spec.props.id)
    try {
      tree.mount(() => <For each={items()}>{id => {
        onCleanup(() => cleaned.push(id))
        return <Rect id={id} transition={{ exit: { opacity: 0 }, animation: { durationMs: 10 },
          onExitComplete() {
            if (id !== 1) return
            if (action === "reload") {
              tree.reload(() => <Rect id="replacement" />)
            } else if (action === "append") {
              setItems([4, 0])
              expect(tree.root.children).toContain(survivor)
            } else throw new Error("exit callback")
          },
        }} />
      }}</For>)
      survivor = tree.root.children[0]
      setItems([0])
      tree.updateTransitions(0)
      if (action === "throw") {
        expect(() => tree.updateTransitions(11)).toThrow("exit callback")
        expect(ids()).toEqual([0, 2, 3])
        tree.updateTransitions(12)
      } else tree.updateTransitions(11)
      expect(ids()).toEqual(action === "append" ? [4, 0] : action === "reload" ? ["replacement"] : [0])
    } finally { tree.dispose() }
    expect(cleaned.sort()).toEqual(action === "append" ? [0, 1, 2, 3, 4] : [0, 1, 2, 3])
  }
})

test("an exit publishes the owner of a shared host before cleanup, including reentrant attachments", () => {
  for (const timing of ["before", "during", "throw"] as const) {
    const tree = new FineTree()
    const [items, setItems] = createSignal([0, 1, 2, 3])
    let left!: HostNode, right!: HostNode, shared!: HostNode
    let observing = false
    const seen: HostNode["owner"][] = []
    try {
      tree.mount(() => {
        shared = Rect({})
        right = Col({})
        left = Col({ children: [shared, For({
          get each() { return items() },
          children(id) {
            onCleanup(() => {
              if (!observing) return
              seen.push(shared.owner)
              if (id === 1 && timing !== "before") {
                append(right, shared)
                expect(shared.owner).toBe(right)
                // Observing the earlier publication cannot take the child back from its new owner.
                expect(left.children).toContain(shared)
                expect(shared.owner).toBe(right)
                if (timing === "throw") throw new Error("moved during exit")
              }
            })
            return <Rect transition={{ exit: { opacity: 0 }, animation: { durationMs: 10 } }} />
          },
        })] })
        return [left, right]
      })
      setItems([0])
      if (timing === "before") append(right, shared)
      observing = true
      tree.updateTransitions(0)
      if (timing === "throw") {
        expect(() => tree.updateTransitions(11)).toThrow("moved during exit")
        expect(shared.owner).toBe(right)
        tree.updateTransitions(12)
      } else tree.updateTransitions(11)
      expect(seen.length).toBe(3)
      expect(seen.every(owner => owner === left)).toBe(true)
      expect(shared.owner).toBe(left)
    } finally { observing = false; tree.dispose() }
  }
})

test("staggered short exits compact dead slots even while a long exit remains active", () => {
  const tree = new FineTree()
  const [items, setItems] = createSignal<number[]>([0, 1])
  let slot!: FineSlot
  try {
    tree.mount(() => {
      slot = For({
        get each() { return items() },
        children(id) {
          return <Rect id={String(id)} transition={{ exit: { opacity: 0 }, animation: { durationMs: id === 0 ? 10_000 : 10 } }} />
        },
      })
      return slot
    })
    // Retire item 0 with a long-lived exit while item 1 stays live.
    setItems([1])
    tree.updateTransitions(0)
    let t = 0
    for (let batch = 0; batch < 80; batch++) {
      const id = 100 + batch
      setItems([1, id])
      setItems([1])
      t += 1
      tree.updateTransitions(t)
      t += 15
      tree.updateTransitions(t)
    }
    // Live item 1 + 1 active long exit + bounded dead slots (never 80).
    expect(slot.items.length).toBeLessThan(40)
    expect(tree.root.children.map(n => n.spec.props.id)).toEqual(["0", "1"])
    tree.updateTransitions(t + 10_500)
    expect(slot.items.length).toBe(1)
    expect(tree.root.children.map(n => n.spec.props.id)).toEqual(["1"])
  } finally {
    tree.dispose()
  }
})
