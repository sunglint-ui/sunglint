import { expect, test } from "bun:test"
import { Col, Overlay, batch, createContext, createMemo, createRenderEffect, createRoot, createSignal, createStore, mergeProps, observe, signal, useContext, useStore } from "../src"
import { Observation, FineTree, createComponent } from "../src/host"

const noop = () => {}

test("batch publishes one snapshot across several signals after the outer callback", () => {
  const width = signal(640)
  const height = signal(480)
  const sizes: [number, number][] = []
  const stop = observe(() => { sizes.push([width.get(), height.get()]) })
  try {
    const result = batch(() => {
      width.set(700)
      batch(() => {
        height.set(600)
        width.set(800)
      })
      expect(sizes).toEqual([[640, 480]])
      return [width.get(), height.get()]
    })
    expect(result).toEqual([800, 600])
    expect(sizes).toEqual([[640, 480], [800, 600]])
  } finally {
    stop()
  }
})

test("writes during notification merge with observers that are still waiting", () => {
  const quantity = signal(0)
  const total = signal(0)
  const snapshots: [number, number][] = []
  const stopCalculating = observe(() => {
    const count = quantity.get()
    batch(() => total.set(count * 2))
  })
  const stopReading = observe(() => { snapshots.push([quantity.get(), total.get()]) })
  try {
    batch(() => {
      quantity.set(2)
      total.set(1)
    })
    expect(snapshots).toEqual([[0, 0], [2, 4]])
  } finally {
    stopReading()
    stopCalculating()
  }
})

test("batch delivers pending notifications even when the callback and an observer throw", () => {
  const first = signal(0)
  const second = signal(0)
  const writeError = new Error("write failed")
  const observerError = new Error("observer failed")
  const snapshots: [number, number][] = []
  const stopThrowing = observe(() => { if (first.get() === 1) throw observerError })
  const stopReading = observe(() => { snapshots.push([first.get(), second.get()]) })
  try {
    let failure: unknown
    try {
      batch(() => {
        first.set(1)
        second.set(2)
        throw writeError
      })
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(AggregateError)
    expect((failure as AggregateError).errors).toEqual([writeError, observerError])
    expect(snapshots).toEqual([[0, 0], [1, 2]])
    second.set(3)
    expect(snapshots).toEqual([[0, 0], [1, 2], [1, 3]])
  } finally {
    stopReading()
    stopThrowing()
  }
})

test("context updates consumers through layout and overlays and respects nested providers", () => {
  const Theme = createContext("system")
  const [theme, setTheme] = createSignal("light")
  const seen: string[] = []
  function Consumer(props: { name: string }) {
    createRenderEffect(() => { seen.push(props.name + "=" + useContext(Theme)) })
    return null
  }
  function Provider() {
    return Theme.Provider({
      get value() { return theme() },
      get children() {
        return [
          Col({ children: createComponent(Consumer, { name: "content" }) }),
          Overlay({
            open: true, placement: { kind: "center" },
            get children() { return createComponent(Consumer, { name: "panel" }) },
          }),
          Theme.Provider({ value: "nested", get children() { return createComponent(Consumer, { name: "nested" }) } }),
        ]
      },
    })
  }
  const tree = new FineTree(noop, noop)
  tree.mount(() => [createComponent(Consumer, { name: "outside" }), createComponent(Provider, {})])
  expect(seen).toEqual(["outside=system", "content=light", "panel=light", "nested=nested"])

  setTheme("dark")
  expect(seen.slice(4)).toEqual(["content=dark", "panel=dark"])
  expect(tree.hasReactiveWork).toBe(false)
  tree.dispose()
  setTheme("light")
  expect(seen).toHaveLength(6)
  expect(tree.hasReactiveWork).toBe(false)
})

test("store subscriptions track selected values and clean up when a store is replaced", () => {
  type Counter = { count: number; name: string; increment(): void }
  const first = createStore<Counter>((set, get) => ({
    count: 0, name: "first", increment: () => set({ count: get().count + 1 }),
  }))
  const second = createStore<Counter>((set) => ({
    count: 8, name: "second", increment: () => set(state => ({ count: state.count + 1 })),
  }))
  const seen: number[] = []
  const updates: number[][] = []
  const unsubscribe = first.subscribe((state, previous) => updates.push([previous.count, state.count]))
  function Consumer(props: { store: typeof first }) {
    const count = useStore(props.store, state => state.count)
    createRenderEffect(() => { seen.push(count()) })
    return null
  }

  const tree = new FineTree(noop, noop)
  tree.mount(() => createComponent(Consumer, { store: first }))
  const initial = first.getState()
  first.setState({})
  first.setState({ count: 0 })
  first.setState(state => ({ name: state.name }))
  expect(first.getState()).toBe(initial)
  expect(updates).toEqual([])
  expect(tree.hasReactiveWork).toBe(false)

  first.setState({ name: "changed" })
  expect(tree.hasReactiveWork).toBe(false)
  first.getState().increment()
  expect(seen).toEqual([0, 1])
  expect(updates).toEqual([[0, 0], [0, 1]])

  unsubscribe()
  tree.mount(() => createComponent(Consumer, { store: second }))
  first.getState().increment()
  expect(tree.hasReactiveWork).toBe(false)
  second.getState().increment()
  expect(seen).toEqual([0, 1, 8, 9])
  expect(updates).toHaveLength(2)

  tree.dispose()
  second.getState().increment()
  expect(tree.hasReactiveWork).toBe(false)
})

test("Observation reuses stable dependencies and handles switches, reorders, large sets, provisional writes, and throws", () => {
  const a = signal(1)
  const b = signal(2)
  const c = signal(3)
  let invalidations = 0
  const obs = new Observation(() => { invalidations++ })

  // 1-dep stable + repeated read in same run
  obs.run(() => a.get() + a.get())
  a.set(10)
  expect(invalidations).toBe(1)

  // Switch 1-dep A -> B
  obs.run(() => b.get())
  a.set(11)
  expect(invalidations).toBe(1)
  b.set(20)
  expect(invalidations).toBe(2)

  // Switch 1-dep B -> [C, B] (promotes to list while retaining B)
  obs.run(() => c.get() + b.get())
  b.set(21)
  c.set(30)
  expect(invalidations).toBe(4)

  // Reorder and shrink [C, B] -> [A, C] (drops B)
  obs.run(() => a.get() + c.get())
  b.set(22)
  expect(invalidations).toBe(4)
  a.set(12)
  c.set(31)
  expect(invalidations).toBe(6)

  // Writing a provisional previous dependency before reading it must not invalidate.
  obs.run(() => {
    a.set(13)
    return c.get()
  })
  expect(invalidations).toBe(6)
  a.set(14) // dropped after run finished
  expect(invalidations).toBe(6)
  c.set(32)
  expect(invalidations).toBe(7)

  // Grow beyond indexThreshold (> 16 deps), reorder, and shrink back to 1 dep
  const many = Array.from({ length: 24 }, (_, i) => signal(i))
  obs.run(() => many.reduce((sum, s) => sum + s.get(), 0))
  many[20].set(200)
  expect(invalidations).toBe(8)
  obs.run(() => many[20].get() + many[0].get() + many[20].get())
  many[10].set(100)
  expect(invalidations).toBe(8)
  many[20].set(201)
  many[0].set(101)
  expect(invalidations).toBe(10)

  // Shrink back to 1 dep and then throw before reading it
  obs.run(() => a.get())
  expect(() => obs.run(() => { throw new Error("boom") })).toThrow("boom")
  a.set(15)
  expect(invalidations).toBe(10)

  // Clear inside run + subsequent track still tracks the new dep
  obs.run(() => {
    obs.clear()
    return b.get()
  })
  b.set(23)
  expect(invalidations).toBe(11)
  obs.clear()
  b.set(24)
  expect(invalidations).toBe(11)
})

test("mergeProps lets later props win, falls through undefined and merges style objects field by field", () => {
  const [accent, setAccent] = createSignal("accent")
  const base = { width: 10, style: { radius: 4, fill: "surface" } }
  const style = { fill: "danger" }
  const merged = mergeProps(base, { get style() { return { fill: accent() } }, width: undefined }, { height: 5 })
  expect(merged.width).toBe(10)
  expect(merged.height).toBe(5)
  expect(merged.style).toEqual({ radius: 4, fill: "accent" })
  setAccent("success")
  expect(merged.style).toEqual({ radius: 4, fill: "success" })
  expect(base.style).toEqual({ radius: 4, fill: "surface" })
  // One style is passed through untouched, and a non-object style replaces the earlier ones.
  expect(mergeProps({ style }, {}).style).toBe(style)
  expect(mergeProps(base, { style: undefined }).style).toBe(base.style)
})

test("a memo that first recomputes inside an Observation still follows the legacy signals it reads", () => {
  createRoot(dispose => {
    const locale = signal("en")
    const label = createMemo(() => `label:${locale.get()}`)
    const seen = new Observation(() => {})
    const read = () => seen.run(() => label())
    expect(read()).toBe("label:en")
    // Each write recomputes the memo from inside the observation's run; later writes must still reach it.
    for (const next of ["zh", "ja", "en", "fr"]) {
      locale.set(next)
      expect(read()).toBe(`label:${next}`)
    }
    dispose()
  })
})

test("an uninitialized signal reads undefined and can return to that state", () => {
  const [read, write] = createSignal<string>()
  createRoot(dispose => {
    const seen: (string | undefined)[] = []
    createRenderEffect(() => { seen.push(read()) })
    write(prev => prev ?? "first")
    write(undefined)
    write(undefined)
    expect(seen).toEqual([undefined, "first", undefined])
    dispose()
  })
})
