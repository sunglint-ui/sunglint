import { expect, spyOn, test } from "bun:test"
import { batch, createEffect, createMemo, createRenderEffect, createRoot, createSelector, createStore, observe, onCleanup, signal, useStore, type Store } from "../src"
import { EffectQueue } from "../src/runtime/effects"
import { createTreeRoot, KeyedSources, Observation } from "../src/runtime/reactive"
import { random } from "./harness"

test("a field change only invalidates observers of that field, including absent and symbol keys", () => {
  const symbol = Symbol("item")
  const store = createStore<Record<PropertyKey, number>>({ pulse: 0, [symbol]: 1 })
  createRoot(dispose => {
    const stops: (() => void)[] = []
    try {
      const keys = Array.from({ length: 512 }, (_, i) => i === 0 ? symbol : i)
      const reads = keys.map(() => 0)
      keys.forEach((key, index) => {
        const value = useStore(store, key)
        stops.push(observe(() => { value(); reads[index]++ }))
      })
      store.setState({ pulse: 2 })
      expect(reads.reduce((a, b) => a + b)).toBe(keys.length)
      store.setState({ "32": 8 })
      expect(reads[32]).toBeGreaterThan(1)
      const after = [...reads]
      store.setState({ [symbol]: 2, 32: 8 })
      expect(reads[0]).toBeGreaterThan(after[0])
      expect(reads.slice(1)).toEqual(after.slice(1))
      const settled = [...reads]
      for (const stop of stops) stop()
      dispose()
      store.setState({ [symbol]: 3, 32: 9 })
      expect(reads).toEqual(settled)
    } finally { for (const stop of stops) stop(); dispose() }
  })
})

test("field selections agree with immutable snapshots through batches, branches and aliased keys", () => {
  const sym = Symbol("slot")
  const keys = ["a", "b", 0, sym, "__proto__", "absent"] as const
  type State = Record<PropertyKey, number>
  for (let seed = 1; seed <= 12; seed++) createRoot(dispose => {
    const roll = random(seed)
    const pick = (n: number) => Math.floor(roll() * n)
    const store = createStore<State>({ a: 1, b: 2, 0: -0, [sym]: NaN, ["__proto__"]: 5 })
    const full = useStore(store)
    const fields = keys.map(k => useStore(store, k))
    const which = signal(0)
    const branch = createMemo(() => fields[which.get()]())
    let model: State = store.getState()
    const publications: State[] = []
    createRenderEffect(() => {
      const state = full()
      for (let i = 0; i < keys.length; i++) expect(fields[i]()).toBe(state[keys[i]])
      expect(branch()).toBe(state[keys[which.get()]])
      publications.push(state)
    })
    try {
      for (let step = 0; step < 60; step++) {
        const before = model, count = publications.length
        batch(() => {
          for (let j = 0, writes = 1 + pick(4); j < writes; j++) {
            const k = keys[pick(keys.length)]
            const value = [0, -0, NaN, pick(20), model[k]][pick(5)]
            const patch = { [k]: value }
            if (pick(2)) store.setState(patch)
            else store.setState(s => { expect(s).toEqual(model); return patch })
            if (!Object.hasOwn(model, k) || !Object.is(model[k], value)) model = { ...model, ...patch }
            which.set(pick(keys.length))
            expect(branch()).toBe(model[keys[which.get()]])
            expect(full()).toEqual(model)
          }
        })
        expect(publications.length - count).toBeLessThanOrEqual(1)
        expect(store.getState()).toEqual(model)
        if (model !== before) expect(publications.at(-1)).toBe(store.getState())
      }
    } finally { dispose() }
  })
})

test("opaque selectors see the real snapshot and third-party reactive stores retain their receiver", () => {
  const initial = { a: 2, b: 3 }
  const store = createStore(initial)
  const raw = signal(initial)
  const foreign: Store<typeof initial> = {
    getState() { expect(this).toBe(foreign); return raw.get() },
    setState() {}, subscribe() { return () => {} },
  }
  const wrapped = createStore(initial)
  wrapped.getState = function () { expect(this).toBe(wrapped); return raw.get() }
  createRoot(dispose => {
    try {
      const foreignA = useStore(foreign, "a"), wrappedB = useStore(wrapped, "b")
      const byIdentity = useStore(store, s => [s, s === initial, Object.keys(s).join()] as const)
      const full = useStore(store)
      expect(byIdentity()[0]).toBe(initial)
      store.setState({ b: 4 })
      expect(byIdentity()).toEqual([{ a: 2, b: 4 }, false, "a,b"])
      expect(byIdentity()[0]).toBe(full())
      expect(byIdentity()[0]).toBe(store.getState())
      raw.set({ a: 5, b: 6 })
      expect(foreignA()).toBe(5)
      expect(wrappedB()).toBe(6)
    } finally { dispose() }
  })
})

test("field and full subscriptions publish atomically when an updater writes again or an accessor throws", () => {
  const store = createStore({ a: 0, b: 0, c: 0 })
  store.setState({ c: 1 })
  createRoot(dispose => {
    const a = useStore(store, "a"), b = useStore(store, "b")
    const states: number[][] = []
    const stop = store.subscribe((next, prev) => {
      expect([a(), b()]).toEqual([next.a, next.b])
      states.push([prev.a, prev.b, next.a, next.b])
    })
    try {
      const first = store.getState()
      store.setState(old => {
        store.setState({ b: 7 })
        expect(old).toBe(first)
        return { a: 3 }
      })
      expect([a(), b()]).toEqual([3, 0])
      expect(states).toEqual([[0, 0, 0, 7], [0, 7, 3, 0]])
      const saved = store.getState()
      expect(() => store.setState({ a: 8, get b(): number { throw Error("getter") } })).toThrow("getter")
      expect(store.getState()).toBe(saved)
      expect([a(), b()]).toEqual([3, 0])
    } finally { stop(); dispose() }
  })
})

test("field reads preserve accessor receivers, spread order and inherited properties", () => {
  const log: string[] = []
  const proto = { get derived() { return this.count * 3 }, count: 0 }
  const initial = Object.assign(Object.create(proto), { count: 2 })
  Object.defineProperty(initial, "value", { enumerable: true, get() { log.push("previous"); return this.count } })
  Object.defineProperty(initial, "hidden", { value: 42 })
  const store = createStore<Record<string, number>>(initial)
  createRoot(dispose => {
    try {
      const value = useStore(store, "value"), hidden = useStore(store, "hidden"), derived = useStore(store, "derived")
      expect([value(), hidden(), derived()]).toEqual([2, 42, 6])
      log.length = 0
      store.setState({ get value() { log.push("patch"); return 4 } })
      expect(log).toEqual(["previous", "patch"])
      expect([value(), hidden(), derived()]).toEqual([4, undefined, undefined])
      log.length = 0
      store.setState({ get value() { log.push("patch"); return 4 } })
      expect(log).toEqual(["patch"])
    } finally { dispose() }
  })
})

test("only unpublished data can be reused, even when patch evaluation reenters the store", () => {
  const initial = Object.freeze({ a: 0, b: 1, tag: "initial" })
  const store = createStore<{ a: number; b: number; tag: string }>(initial)
  const held = [store.getState()]
  store.setState({ a: 2 })
  store.setState({ b: 3 })
  store.setState({ get a() {
    held.push(Object.freeze(store.getState()))
    expect(store.getState()).toBe(held[1])
    store.setState({ tag: "nested" })
    held.push(store.getState())
    return 4
  } })
  expect(store.getState()).toEqual({ a: 4, b: 3, tag: "initial" })
  store.setState({ a: 5 })
  store.setState({ b: 6 })
  store.setState(prev => { held.push(Object.freeze(prev)); return { tag: "last" } })
  store.setState({ a: 7 })
  expect(held).toEqual([initial, { a: 2, b: 3, tag: "initial" }, { a: 2, b: 3, tag: "nested" },
    { a: 5, b: 6, tag: "initial" }])
})

test("custom keyed predicates distinguish the two signed zeros", () => {
  const current = signal(1)
  createRoot(dispose => {
    const selected = createSelector(current.get, (key: number, value) => Object.is(key, value))
    let negative = false, positive = false
    createRenderEffect(() => { negative = selected(-0) })
    createRenderEffect(() => { positive = selected(0) })
    try {
      for (const value of [-0, NaN, 0, -0, 1]) {
        current.set(value)
        expect([negative, positive]).toEqual([Object.is(value, -0), Object.is(value, 0)])
      }
    } finally { dispose() }
  })
})

test("keyed predicates read store writes inside a batch and restore subscriptions created at an intermediate value", () => {
  createRoot(dispose => {
    const store = createStore({ selected: 1 })
    const matches = createSelector(useStore(store, "selected"))
    const seen: boolean[] = []
    try {
      batch(() => {
        store.setState({ selected: 2 })
        expect(matches(2)).toBe(true)
        createRenderEffect(() => { seen.push(matches(2)) })
        store.setState({ selected: 1 })
        expect(matches(1)).toBe(true)
      })
      expect(seen).toEqual([true, false])
      store.setState({ selected: 2 })
      expect(seen.at(-1)).toBe(true)
    } finally { dispose() }
  })
})

test("changed fields come from the keys a patch actually publishes", () => {
  const store = createStore({ a: 0, b: 0 })
  store.setState({ a: 1 })
  createRoot(dispose => {
    const b = useStore(store, "b")
    const seen: number[] = []
    createRenderEffect(() => { seen.push(b()) })
    let enumeration = 0
    const patch = new Proxy({ a: 10, b: 12 }, { ownKeys: () => ++enumeration === 1 ? ["a"] : ["b"] })
    try {
      store.setState(patch)
      expect(store.getState()).toEqual({ a: 1, b: 12 })
      expect(seen).toEqual([0, 12])
    } finally { dispose() }
  })
})

test("published snapshots and custom predicates compare against the field value their readers saw", () => {
  createRoot(dispose => {
    const current = signal(1), threshold = signal(1)
    const matches = createSelector(current.get, (_key: string, value) => value >= threshold.get())
    const seen: boolean[] = []
    const store = createStore({ a: 1, b: 0 })
    const value = useStore(store, "a")
    try {
      createRenderEffect(() => { seen.push(matches("row")) })
      threshold.set(3)
      current.set(3)
      expect(seen).toEqual([true, false, true])
      store.setState({ b: 1 })
      const snapshot = store.getState()
      Object.defineProperty(snapshot, "a", { enumerable: true, get: () => 9 })
      expect(useStore(store, "a")()).toBe(9)
      store.setState({ b: 2 })
      expect(value()).toBe(9)
    } finally { dispose() }
  })
})

test("publishing a plain field detaches a reactive initial getter even when its value is equal", () => {
  createRoot(dispose => {
    const source = signal(1)
    const store = createStore({ get count() { return source.get() }, tick: 0 })
    const count = useStore(store, "count")
    let reads = 0
    const stop = observe(() => { count(); reads++ })
    try {
      store.setState({ tick: 1 })
      const settled = reads
      source.set(2)
      expect(reads).toBe(settled)
      expect(count()).toBe(1)
    } finally { stop(); dispose() }
  })
})

test("an early field read during synchronous host wake cannot consume another reader's notification", () => {
  for (const expose of [false, true]) createRoot(dispose => {
    const store = createStore({ value: 0 })
    const field = useStore(store, "value")
    const seen: number[] = [], early: number[] = []
    createRenderEffect(() => { seen.push(field()) })
    let armed = false
    const queue = new EffectQueue(() => {
      if (!armed) return
      armed = false
      if (expose) store.getState()
      early.push(useStore(store, "value")())
    })
    try {
      createTreeRoot(queue, disposeTree => {
        try {
          createEffect(() => { store.getState() })
          queue.flush()
          armed = true
          store.setState({ value: 1 })
          expect(early).toEqual([1])
          expect(seen).toEqual([0, 1])
          queue.flush()
        } finally { disposeTree() }
      })
    } finally { dispose() }
  })
})

test("nested publication, read-ahead or replacement supersedes older snapshot entries", () => {
  for (const route of ["flushPending", "updateAll"] as const) for (const first of [0, 1]) {
    for (const action of ["consume", "publish", "read", "replace"]) {
      const fields = new KeyedSources<number, number>()
      const second = 1 - first
      const reads: number[] = [], notified: number[] = []
      const current = new Observation(() => { notified.push(second) })
      const trigger = new Observation(() => {
        notified.push(first)
        if (action === "consume") fields.update(second, () => 1, 1)
        else if (action === "publish") fields.update(second, () => 2, 2)
        else {
          if (action === "replace") current.clear()
          current.run(() => fields.read(second, () => 2, 2))
        }
      })
      try {
        for (const revision of [0, 1]) {
          trigger.run(() => fields.read(first, () => revision, revision))
          current.run(() => fields.read(second, () => revision, revision))
        }
        fields[route](key => { reads.push(key); return 1 }, 1)
        expect(reads).toEqual([first])
        expect(notified).toEqual(action === "publish" || action === "consume" ? [first, second] : [first])
        fields.flushPending(key => { reads.push(key); return 2 }, 2)
        expect(reads).toEqual(action === "read" ? [first, second] : [first])
        expect(notified).toEqual(action === "replace" ? [first] : [first, second])
        const latest = action === "consume" ? 1 : 2
        expect(current.run(() => fields.read(second, () => -1, latest))).toBe(latest)
      } finally {
        trigger.clear()
        current.clear()
      }
      expect(fields.size).toBe(0)
    }
  }
})

test("clearing the final reader during sampling cannot enqueue a retired source", () => {
  const fields = new KeyedSources<string, number>()
  const reader = new Observation(() => {})
  reader.run(() => fields.read("k", () => 0, 0))
  reader.run(() => fields.read("k", () => { reader.clear(); return 1 }, 1))
  expect(fields.size).toBe(0)
  fields.flushPending(() => { throw new Error("sampled a retired source") }, 1)
})

test("a newer revision published during sampling cannot be rolled back by the returning read", () => {
  for (const route of ["read", "update", "updateAll", "flushPending"] as const) {
    const fields = new KeyedSources<string, number>()
    let calls = 0
    const observer = new Observation(() => { calls++ })
    try {
      observer.run(() => fields.read("k", () => 0, 0))
      if (route === "flushPending") observer.run(() => fields.read("k", () => 1, 1))
      const sample = () => { fields.update("k", () => 2, 2); return 1 }
      if (route === "read") observer.run(() => fields.read("k", sample, 1))
      else if (route === "update") fields.update("k", sample, 1)
      else fields[route](sample, 1)
      expect(observer.run(() => fields.read("k", () => -1, 2))).toBe(2)
      fields.flushPending(() => -1, 2)
      expect(calls).toBe(1)
    } finally { observer.clear() }
  }
})

test("each published private field is sampled once across its subscribers", () => {
  const fields = new KeyedSources<number, number>()
  const keys = Array.from({ length: 32 }, (_, i) => i)
  let revision = 0, samples = 0
  const sample = (key: number) => { samples++; return key + revision }
  const stops: (() => void)[] = []
  try {
    for (const key of keys) {
      for (let i = 0; i < 3; i++) stops.push(observe(() => {
        expect(fields.read(key, sample, revision)).toBe(key + revision)
      }))
    }
    expect(samples).toBe(keys.length)
    for (let i = 0; i < 8; i++) {
      samples = 0
      batch(() => { fields.updateAll(sample, ++revision) })
      expect(samples).toBe(keys.length)
    }
  } finally { for (const stop of stops) stop() }
  expect(fields.size).toBe(0)
})

test("createSelector pulled during an initial render effect defers unrelated flushes and isolates custom predicates", () => {
  createRoot(dispose => {
    const selected = signal(1)
    const other = signal(0)
    const threshold = signal(true)
    let sourceReads = 0
    const isSelected = createSelector(() => { sourceReads++; return selected.get() })
    let predicateSourceReads = 0
    const matches = createSelector(
      () => { predicateSourceReads++; return selected.get() },
      (_key: string, value: number) => value > 0 ? threshold.get() : false,
    )
    const flushed: string[] = []
    let leakedCleanup = 0
    const obs = new Observation(() => {
      flushed.push("obs")
      onCleanup(() => { leakedCleanup++ })
    })
    try {
      obs.run(() => { other.get() })
      createRenderEffect(() => { isSelected(1) })
      createRenderEffect(() => { matches("row") })
      createRenderEffect(() => { if (other.get() > 0) flushed.push("other") })

      // Pulling isSelected mid-effect must not flush unrelated effects or attach cleanups to selector refresh.
      let flushedMidEffect = false
      createRenderEffect(() => {
        other.set(1)
        selected.set(2)
        expect(isSelected(2)).toBe(true)
        flushedMidEffect = flushed.length > 0
      })
      expect(flushedMidEffect).toBe(false)
      expect(flushed).toEqual(["other", "obs"])

      // Custom predicate reads must not subscribe the selector's refresh computation to external signals.
      const readsBefore = predicateSourceReads
      threshold.set(false)
      expect(predicateSourceReads).toBe(readsBefore)
      selected.set(3)
      expect(leakedCleanup).toBe(0)
    } finally {
      obs.clear()
      dispose()
    }
  })
})

test("functional updaters, subscribers and derived selectors still notify only patched fields", () => {
  const keys = Array.from({ length: 64 }, (_, i) => `k${i}`)
  const initial = Object.fromEntries(keys.map(k => [k, 0])) as Record<string, number>
  const store = createStore(initial)
  const updateAll = spyOn(KeyedSources.prototype, "updateAll")
  const reads = keys.map(() => 0)
  let snapshots = 0
  let derivedReads = 0
  createRoot(dispose => {
    const unsub = store.subscribe(() => { snapshots++ })
    try {
      const derived = useStore(store, s => s.k0 + s.k1)
      createRenderEffect(() => { derived(); derivedReads++ })
      keys.forEach((key, i) => {
        const field = useStore(store, key)
        createRenderEffect(() => { field(); reads[i]++ })
      })
      // First write transitions external initial object to a store-owned snapshot.
      store.setState({ k0: 1 })
      expect(reads[0]).toBe(2)
      expect(snapshots).toBe(1)
      updateAll.mockClear()

      // Subsequent writes with functional updater + active subscriber + derived selector must stay O(|patch|).
      store.setState(prev => ({ k0: prev.k0 + 1 }))
      expect(updateAll).toHaveBeenCalledTimes(0)
      expect(reads[0]).toBe(3)
      expect(reads.slice(1).every(n => n === 1)).toBe(true)
      expect(snapshots).toBe(2)
      expect(derived()).toBe(2)
      expect(derivedReads).toBe(3)
    } finally {
      updateAll.mockRestore()
      unsub()
      dispose()
    }
  })
})

test("KeyedSources triggers onDerivedRead even when the observer already read the same signal earlier", () => {
  const sig = signal(1)
  const fields = new KeyedSources<string, number>()
  let derivedCalls = 0
  createRoot(dispose => {
    try {
      createRenderEffect(() => {
        sig.get()
        fields.read("a", () => sig.get(), 0, () => { derivedCalls++ })
      })
      expect(derivedCalls).toBe(1)
      sig.set(2)
      expect(derivedCalls).toBe(2)
    } finally { dispose() }
  })
})
