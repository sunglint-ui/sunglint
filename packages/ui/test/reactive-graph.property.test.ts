// Property: after every write settles, every render effect, effect and re-running Observation has seen the current
// value of everything it read, and every memo equals its function of its sources. Random graphs mix `signal()` objects,
// `createSignal` tuples, memos, both effect kinds and Observations, under single writes, batches, untracked reads,
// Observation clears, and effects that write further signals.
import { expect, test } from "bun:test"
import {
  batch, catchError, createEffect, createMemo, createRenderEffect, createRoot, createSelector, createSignal,
  mergeProps, onCleanup, signal, splitProps, untracked,
} from "../src"
import { selectKey } from "../src/compiler-runtime"
import { EffectQueue } from "../src/runtime/effects"
import { createKeyedProjection, createTreeRoot, Observation } from "../src/runtime/reactive"
import { random } from "./harness"

function check(seed: number): void {
  const next = random(seed)
  const int = (n: number) => Math.floor(next() * n)
  createRoot(dispose => {
    const reads: (() => number)[] = []
    const writes: ((value: number) => void)[] = []
    /** The signals each read depends on, so effects only write signals above everything they read: no cycles. */
    const signalsOf: Set<number>[] = []
    const signals = 3 + int(5)
    for (let i = 0; i < signals; i++) {
      if (next() < 0.5) {
        const s = signal(0)
        reads.push(() => s.get())
        writes.push(value => s.set(value))
      } else {
        const [get, set] = createSignal(0)
        reads.push(get)
        writes.push(value => { set(value) })
      }
      signalsOf.push(new Set([i]))
    }
    const pick = () => Array.from({ length: 1 + int(3) }, () => int(reads.length))
    const union = (deps: number[]) => new Set(deps.flatMap(dep => [...signalsOf[dep]]))
    const checks: (() => void)[] = []

    for (let m = int(4); m > 0; m--) {
      const deps = pick()
      const gated = next() < 0.3
      const compute = () => {
        let total = 0
        for (const dep of deps) total += gated && total > 3 ? 0 : reads[dep]()
        return total
      }
      const memo = createMemo(compute)
      reads.push(memo)
      signalsOf.push(union(deps))
      checks.push(() => expect(untracked(memo)).toBe(untracked(compute)))
    }

    for (let e = int(4); e > 0; e--) {
      const deps = pick()
      const above = Math.max(...union(deps)) + 1
      const target = above < signals && next() < 0.4 ? above + int(signals - above) : -1
      let seen = ""
      const run = () => {
        const values = deps.map(dep => reads[dep]())
        seen = values.join()
        if (target >= 0 && values[0] % 3 === 1) untracked(() => writes[target](values[0] + 1))
      }
      if (next() < 0.5) createRenderEffect(run)
      else createEffect(run)
      checks.push(() => expect(seen).toBe(untracked(() => deps.map(dep => reads[dep]()).join())))
    }

    const observations: Observation[] = []
    for (let o = int(4); o > 0; o--) {
      const deps = pick()
      let seen = ""
      let cleared = false
      const read = () => { seen = deps.map(dep => reads[dep]()).join() }
      const observation: Observation = new Observation(() => observation.run(read))
      observation.run(read)
      observations.push(observation)
      checks.push(() => {
        if (!cleared) expect(seen).toBe(untracked(() => deps.map(dep => reads[dep]()).join()))
      })
      const clear = observation.clear.bind(observation)
      observation.clear = () => {
        cleared = true
        clear()
      }
    }

    for (let step = 0; step < 25; step++) {
      const roll = next()
      if (roll < 0.5) writes[int(signals)](int(6))
      else if (roll < 0.8) {
        const changes = Array.from({ length: 1 + int(3) }, () => [int(signals), int(6)] as const)
        batch(() => { for (const [index, value] of changes) writes[index](value) })
      } else if (roll < 0.9 && observations.length) observations[int(observations.length)].clear()
      else untracked(reads[int(reads.length)])
      for (const verify of checks) verify()
    }
    for (const observation of observations) observation.clear()
    dispose()
  })
}

test("effects, memos and observations settle on the current values", () => {
  for (let seed = 1; seed <= 400; seed++) check(seed)
})

test("a render effect scheduled by a standalone effect's write still runs", () => {
  createRoot(dispose => {
    const [value, setValue] = createSignal(0)
    const [trigger, setTrigger] = createSignal(0)
    const seen: number[] = []
    createRenderEffect(() => { seen.push(value()) })
    createRenderEffect(() => { value() })
    createEffect(() => { if (trigger() === 1) setValue(42) })
    setTrigger(1)
    expect(seen).toEqual([0, 42])
    dispose()
  })
})

test("a sole Observation clearing and re-subscribing during invalidate runs once", () => {
  const s = signal(0)
  let runs = 0
  const obs = new Observation(() => {
    runs++
    if (runs > 5) throw new Error("infinite re-notification")
    obs.clear()
    obs.run(() => s.get())
  })
  obs.run(() => s.get())
  s.set(1)
  expect(runs).toBe(1)
  s.set(2)
  expect(runs).toBe(2)
  obs.clear()
})

test("a sole memo observer batches downstream effects and observations", () => {
  createRoot(dispose => {
    const [source, setSource] = createSignal(1)
    const doubled = createMemo(() => source() * 2)
    const order: string[] = []
    let obsRuns = 0
    const obs = new Observation(() => {
      obsRuns++
      order.push(`obs:${untracked(doubled)}`)
      obs.clear()
      obs.run(() => doubled())
    })
    obs.run(() => doubled())
    createRenderEffect(() => {
      order.push(`effect:${doubled()}`)
    })
    order.length = 0
    obsRuns = 0
    setSource(2)
    expect(obsRuns).toBe(1)
    expect(order).toEqual(["effect:4", "obs:4"])
    obs.clear()
    dispose()
  })
})

test("compiler selections share one refresh until the last live key, including disposal during a batch", () => {
  const [value, set] = createSignal(0)
  let reads = 0
  const source = () => { reads++; return value() }
  const row = (key: number, seen: boolean[]) => createRoot(dispose => {
    createRenderEffect(() => { seen.push(selectKey(source, key)) })
    return dispose
  })
  const a: boolean[] = [], b: boolean[] = []
  expect(selectKey(source, -0)).toBe(true)
  set(1)
  expect(reads).toBe(1) // Untracked reads do not attach a refresh.
  const dropA = row(0, a)
  const dropB = row(1, b)
  expect(reads).toBe(2)
  dropA()
  set(0)
  expect(reads).toBe(3)
  expect(a).toEqual([false])
  expect(b).toEqual([true, false])
  batch(() => { set(1); dropB() })
  set(2)
  expect(reads).toBe(3)
  const dropNaN = row(NaN, a)
  set(NaN)
  expect(reads).toBe(3)
  expect(a).toEqual([false, false])
  dropNaN()
  const drop = row(0, b)
  batch(() => { set(1); set(-0) })
  expect(b).toEqual([true, false, false, true])
  expect(reads).toBe(5)
  drop()
  set(5)
  expect(reads).toBe(5)
})

test("strict key projection and public Object.is selection each follow their own equality during synchronous pulls", () => {
  createRoot(dispose => {
    const [value, set] = createSignal(NaN)
    const same = createSelector(value)
    const keys = [0, -0, NaN, 1]
    const observed: boolean[][] = []
    const read = () => keys.flatMap(key => [selectKey(value, key), same(key)])
    const model = (n: number) => keys.flatMap(key => [n === key, Object.is(n, key)])
    createRenderEffect(() => { observed.push(read()) })
    for (const n of [0, -0, 1, NaN, NaN, -0, 0]) {
      batch(() => {
        set(n)
        const drop = createRoot(stop => {
          createRenderEffect(() => { expect(read()).toEqual(model(n)) })
          return stop
        })
        drop()
      })
      expect(observed.at(-1)).toEqual(model(n))
    }
    dispose()
  })
})

test("createSelector stays subscribed when an observer shifts its read order", () => {
  createRoot(dispose => {
    const [selected, setSelected] = createSignal(1)
    const [flag, setFlag] = createSignal(true)
    const [extra] = createSignal(0)
    const isSelected = createSelector(selected)
    const effectSeen: boolean[] = []
    createRenderEffect(() => {
      if (flag()) extra()
      effectSeen.push(isSelected(1))
    })
    const obsSeen: boolean[] = []
    const obs = new Observation(() => {
      obs.run(() => {
        if (flag()) extra()
        obsSeen.push(isSelected(1))
      })
    })
    obs.run(() => {
      if (flag()) extra()
      obsSeen.push(isSelected(1))
    })
    // Diverge read order so `isSelected(1)` shifts from index 2 to index 1.
    setFlag(false)
    // Subsequent selection changes must still notify both the effect and the Observation.
    setSelected(2)
    setSelected(1)
    expect(effectSeen).toEqual([true, true, false, true])
    expect(obsSeen).toEqual([true, true, false, true])
    obs.clear()
    dispose()
  })
})

test("createSelector batches prev and next key notifications together", () => {
  createRoot(dispose => {
    const [selected, setSelected] = createSignal(1)
    const isSelected = createSelector(selected)
    const order: string[] = []
    const prevObs = new Observation(() => { order.push(`obs-1:${untracked(() => isSelected(1))}`) })
    prevObs.run(() => isSelected(1))
    createRenderEffect(() => {
      if (isSelected(2)) order.push("effect-2:true")
    })
    setSelected(2)
    expect(order).toEqual(["effect-2:true", "obs-1:false"])
    prevObs.clear()
    dispose()
  })
})

test("invariants R1/R2/R4/R5/R8 and historical reactive bugs hold across random seeds", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const next = random(seed)
    const int = (n: number) => Math.floor(next() * n)

    // R1 + R8: initial effect write flushes deterministically & diamond reads are glitch-free + LIFO cleanup.
    createRoot(dispose => {
      const [a, setA] = createSignal(1 + int(5))
      const [b, setB] = createSignal(0)
      const left = createMemo(() => a() * 2)
      const right = createMemo(() => a() + 3)
      const observedDiamonds: number[] = []
      const cleanups: number[] = []

      createRenderEffect(() => {
        // Check pure DAG diamond consistency: left + right always reflects same `a`.
        const curA = a()
        expect(left()).toBe(curA * 2)
        expect(right()).toBe(curA + 3)
        observedDiamonds.push(left() - 2 * curA + right() - (curA + 3))
        if (b() === 0) setB(curA)
      })
      let effectSawB = -1
      createEffect(() => {
        a()
        effectSawB = b()
        const id = 1
        onCleanup(() => cleanups.push(id))
        onCleanup(() => cleanups.push(id + 1))
      })
      expect(observedDiamonds.every(d => d === 0)).toBe(true)
      expect(effectSawB).toBe(untracked(b))

      setA(10 + int(20))
      expect(observedDiamonds.every(d => d === 0)).toBe(true)
      expect(cleanups).toEqual([2, 1])
      dispose()
    })

    // R2: memo throwing stays DIRTY and recovers cleanly once inputs become valid.
    createRoot(dispose => {
      const [bad, setBad] = createSignal(false)
      const [num, setNum] = createSignal(1 + int(10))
      const derived = createMemo(() => {
        if (bad()) throw new Error("boom")
        return num() * 3
      })
      expect(derived()).toBe(untracked(num) * 3)
      setBad(true)
      expect(() => derived()).toThrow("boom")
      expect(() => derived()).toThrow("boom")
      setBad(false)
      expect(derived()).toBe(untracked(num) * 3)
      setNum(7)
      expect(derived()).toBe(21)
      dispose()
    })

    // R4 + Bug 1.3: equal CHECK memo keeps effect quiescent & doesn't re-schedule mid-CHECK; errors reset scheduled flags.
    {
      let wakes = 0
      const queue = new EffectQueue(() => { wakes++ })
      createTreeRoot(queue, dispose => {
        const [x, setX] = createSignal(1)
        const [side, setSide] = createSignal(1)
        const parity = createMemo(() => {
          const v = x() % 2
          if (x() === 3) setSide(v)
          return v
        })
        let runs = 0
        createEffect(() => {
          parity()
          side()
          runs++
        })
        queue.flush()
        expect(runs).toBe(1)
        setX(3) // parity stays 1 -> effect must not re-run and no extra EffectQueue wake occurs during CHECK
        const wakesAfterWrite = wakes
        queue.flush()
        expect(runs).toBe(1)
        expect(wakes).toBe(wakesAfterWrite)

        // Recovery after thrown effect
        let shouldThrow = false
        let healthy = 0
        createEffect(() => {
          x()
          if (shouldThrow) throw new Error("effect-fail")
        })
        createEffect(() => {
          parity()
          healthy++
        })
        queue.flush()
        expect(healthy).toBe(1)
        shouldThrow = true
        setX(5)
        expect(() => queue.flush()).toThrow("effect-fail")
        shouldThrow = false
        setX(4)
        queue.flush()
        expect(healthy).toBe(2)
        dispose()
      })
    }

    // R5: re-entrant Observation.run leaves outer running state intact.
    createRoot(dispose => {
      const [outerSig, setOuterSig] = createSignal(1)
      const [innerSig, setInnerSig] = createSignal(10)
      let outerInvalidations = 0
      let innerInvalidations = 0
      const inner = new Observation(() => { innerInvalidations++ })
      const outer = new Observation(() => { outerInvalidations++ })
      outer.run(() => {
        outerSig()
        inner.run(() => { innerSig() })
      })
      setOuterSig(2)
      setInnerSig(20)
      expect(outerInvalidations).toBe(1)
      expect(innerInvalidations).toBe(1)
      inner.clear()
      outer.clear()
      dispose()
    })

    // Bugs 1.1, 1.2, 1.4, 1.7: stale deps, mergeProps style merging + dynamic getters, splitProps laziness, catchError.
    createRoot(dispose => {
      const [cond, setCond] = createSignal(seed % 2 === 0)
      const [a, setA] = createSignal(1)
      const [b, setB] = createSignal(2)
      let evals = 0
      const branch = createMemo(() => {
        evals++
        return cond() ? a() : b()
      })
      evals = 0
      if (cond()) {
        setB(99)
        expect(evals).toBe(0)
      } else {
        setA(99)
        expect(evals).toBe(0)
      }
      setCond(v => !v)
      branch()
      expect(evals).toBe(1)
      if (cond()) {
        setB(100)
        expect(evals).toBe(1)
      } else {
        setA(100)
        expect(evals).toBe(1)
      }

      const [dyn, setDyn] = createSignal({ style: { padding: 8 }, title: "v1" })
      const merged = mergeProps({ style: { padding: 2, margin: 4 }, extra: 1 }, dyn) as {
        style: { padding: number; margin: number }; title: string; extra: number
      }
      expect(merged.style).toEqual({ padding: 8, margin: 4 })
      expect(merged.title).toBe("v1")
      setDyn({ style: { padding: 12 }, title: "v2" })
      expect(merged.style).toEqual({ padding: 12, margin: 4 })
      expect(merged.title).toBe("v2")
      const [picked, rest] = splitProps(merged, ["title"])
      expect(picked.title).toBe("v2")
      expect(rest.extra).toBe(1)

      let caught: unknown
      catchError(() => { throw new Error("handled") }, err => { caught = err })
      expect((caught as Error).message).toBe("handled")
      dispose()
    })
  }
})

test("memo propagation visits readers attached by a synchronous effect wake", () => {
  for (const chain of [false, true]) {
    const signalValue = signal(0)
    const invalidations: number[] = []
    const late = new Observation(() => { invalidations.push(signalValue.get()) })
    let duringWake: (() => void) | undefined
    const queue = new EffectQueue(() => {
      const run = duringWake
      duringWake = undefined
      run?.()
    })
    createTreeRoot(queue, dispose => {
      const first = createMemo(signalValue.get)
      const last = chain ? createMemo(first) : first
      try {
        createEffect(() => { last() })
        queue.flush()
        duringWake = () => late.run(first)
        signalValue.set(1)
        expect(invalidations).toEqual([1])
        queue.flush()
      } finally { late.clear(); dispose() }
    })
  }
})

test("subscribers run once in registration order as sources gain and lose readers", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const roll = random(seed), value = signal(0)
    const active = new Set<number>(), delivered: number[] = []
    const observers = Array.from({ length: 8 }, (_, i) => new Observation(() => { delivered.push(i) }))
    for (let i = 1; i <= 100; i++) {
      const index = Math.floor(roll() * observers.length)
      if (roll() < 0.5) {
        observers[index].run(value.get)
        active.add(index)
      } else {
        observers[index].clear()
        active.delete(index)
      }
      delivered.length = 0
      batch(() => { value.set(-i); value.set(i) })
      expect(delivered).toEqual([...active])
    }
    for (const observation of observers) observation.clear()
  }
})

test("the cost of a memo change grows linearly with its readers", () => {
  // 4000 readers take less than a millisecond, and took seven seconds when each visited reader searched all others.
  createRoot(dispose => {
    const [source, setSource] = createSignal(0)
    const memo = createMemo(() => source() * 2)
    let sum = 0
    for (let i = 0; i < 4000; i++) createRenderEffect(() => { sum += memo() })
    const start = performance.now()
    setSource(1)
    expect(performance.now() - start).toBeLessThan(1000)
    expect(sum).toBe(8000)
    dispose()
  })
})

test("a projection keeps its subscription apart from its scope", () => {
  const derive: Record<string, (scope: { get(): { x: string } }, get: () => { x: string }) => { get(): { x: string } }> = {
    spread: (scope, get) => ({ ...scope, get }),
    assign: (scope, get) => Object.assign({}, scope, { get }),
    inherit: (scope, get) => Object.create(scope, { get: { value: get } }),
  }
  for (const [name, copy] of Object.entries(derive)) for (const frozen of [false, true]) createRoot(dispose => {
    const read = createKeyedProjection((scope: { get(): { x: string } }) => scope.get(), (value, key: "x") => value[key])
    const [first, setFirst] = createSignal({ x: "a" })
    const [second, setSecond] = createSignal({ x: "b" })
    const scope = { get: first }
    const seen: string[] = []
    createRenderEffect(() => { seen[0] = read(scope, "x") })
    expect(Reflect.ownKeys(scope), name).toEqual(["get"])
    if (frozen) Object.freeze(scope)
    const other = copy(scope, second)
    createRenderEffect(() => { seen[1] = read(other, "x") })
    expect(seen, name).toEqual(["a", "b"])
    setFirst({ x: "c" })
    setSecond({ x: "d" })
    expect(seen, name).toEqual(["c", "d"])
    dispose()
  })
})
