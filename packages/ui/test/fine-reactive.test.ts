import { describe, expect, test } from "bun:test"
import { EffectQueue } from "../src/runtime/effects"
import {
  batch, createEffect, createMemo, createReactiveContext, createRenderEffect, createRoot,
  createSelector, createSignal, createTreeRoot, mergeProps, onCleanup, onMount, splitProps,
  untracked, useReactiveContext,
} from "../src/runtime/reactive"
import { Observation, signal as legacySignal } from "../src/runtime/reactive"

describe("Setup-once push-pull reactive core", () => {
  test("createSignal supports value and functional updates and respects equality", () => {
    const [count, setCount] = createSignal(1)
    let runs = 0
    createRoot(dispose => {
      createRenderEffect(() => {
        count()
        runs++
      })
      expect(runs).toBe(1)
      setCount(1) // Object.is equal -> no notification
      expect(runs).toBe(1)
      setCount(prev => prev + 2)
      expect(count()).toBe(3)
      expect(runs).toBe(2)
      dispose()
      setCount(4)
      expect(runs).toBe(2)
    })
  })

  test("createMemo is glitch-free on diamond dependencies and prunes unchanged values", () => {
    const [a, setA] = createSignal(1)
    const seen: string[] = []
    let parityRuns = 0
    let parityDownstream = 0

    createRoot(dispose => {
      const b = createMemo(() => a() * 2)
      const c = createMemo(() => a() * 3)
      createRenderEffect(() => {
        seen.push(`${b()}:${c()}`)
      })

      const isEven = createMemo(() => {
        parityRuns++
        return a() % 2 === 0
      })
      createRenderEffect(() => {
        isEven()
        parityDownstream++
      })

      expect(seen).toEqual(["2:3"])
      expect(parityRuns).toBe(1)
      expect(parityDownstream).toBe(1)

      // Diamond update: downstream must run once with consistent (4, 6), never (4, 3)
      setA(2)
      expect(seen).toEqual(["2:3", "4:6"])
      expect(parityRuns).toBe(2)
      expect(parityDownstream).toBe(2)

      // 2 -> 4 keeps isEven() === true: parity memo recomputes, downstream does NOT re-run
      setA(4)
      expect(seen).toEqual(["2:3", "4:6", "8:12"])
      expect(parityRuns).toBe(3)
      expect(parityDownstream).toBe(2)

      dispose()
    })
  })

  test("dynamic branching unsubscribes stale dependencies", () => {
    const [flag, setFlag] = createSignal(true)
    const [left, setLeft] = createSignal("L0")
    const [right, setRight] = createSignal("R0")
    const seen: string[] = []

    createRoot(dispose => {
      createRenderEffect(() => {
        seen.push(flag() ? left() : right())
      })
      expect(seen).toEqual(["L0"])
      setRight("R1") // not tracked while flag is true
      expect(seen).toEqual(["L0"])
      setFlag(false)
      expect(seen).toEqual(["L0", "R1"])
      setLeft("L1") // unsubscribed after branch flip
      expect(seen).toEqual(["L0", "R1"])
      setRight("R2")
      expect(seen).toEqual(["L0", "R1", "R2"])
      dispose()
    })
  })

  test("createSelector notifies O(1) subscribers across 300 rows", () => {
    const [selected, setSelected] = createSignal(0)
    let notifications = 0
    const rowValues: boolean[] = Array(300).fill(false)

    createRoot(dispose => {
      const isSelected = createSelector(selected)
      for (let i = 0; i < 300; i++) {
        createRenderEffect(() => {
          rowValues[i] = isSelected(i)
          notifications++
        })
      }
      expect(notifications).toBe(300)
      expect(rowValues[0]).toBe(true)
      expect(rowValues[1]).toBe(false)

      notifications = 0
      setSelected(42)
      // Only row 0 (deselected) and row 42 (selected) re-run!
      expect(notifications).toBe(2)
      expect(rowValues[0]).toBe(false)
      expect(rowValues[42]).toBe(true)
      dispose()
    })
  })

  test("Owner cleanups run before re-execution and recursively on disposal", () => {
    const [step, setStep] = createSignal(0)
    const log: string[] = []

    createRoot(dispose => {
      onCleanup(() => log.push("root-cleanup"))
      createRenderEffect(() => {
        const s = step()
        log.push(`run:${s}`)
        onCleanup(() => log.push(`cleanup:${s}`))
      })
      expect(log).toEqual(["run:0"])
      setStep(1)
      expect(log).toEqual(["run:0", "cleanup:0", "run:1"])
      dispose()
      expect(log).toEqual(["run:0", "cleanup:0", "run:1", "cleanup:1", "root-cleanup"])
    })
  })

  test("createEffect defers to EffectQueue when inside a tree root", () => {
    let wakes = 0
    const queue = new EffectQueue(() => { wakes++ })
    const [value, setValue] = createSignal(1)
    const log: string[] = []

    createTreeRoot(queue, dispose => {
      onMount(() => log.push("mount"))
      createEffect(() => {
        const v = value()
        log.push(`effect:${v}`)
        onCleanup(() => log.push(`clean:${v}`))
      })
      expect(log).toEqual([])
      expect(wakes).toBeGreaterThan(0)

      queue.flush()
      expect(log).toEqual(["mount", "effect:1"])

      setValue(2)
      expect(log).toEqual(["mount", "effect:1"])
      queue.flush()
      expect(log).toEqual(["mount", "effect:1", "clean:1", "effect:2"])

      dispose()
      expect(log).toEqual(["mount", "effect:1", "clean:1", "effect:2", "clean:2"])
    })
  })

  test("interoperates seamlessly with Observation and batch()", () => {
    const [a, setA] = createSignal(1)
    const [b, setB] = createSignal(10)
    const legacy = legacySignal(100)
    let obsInvalidations = 0
    let effectRuns = 0

    const obs = new Observation(() => { obsInvalidations++ })
    expect(obs.run(() => a() + b())).toBe(11)

    createRoot(dispose => {
      createRenderEffect(() => {
        a()
        legacy.get()
        effectRuns++
      })
      expect(effectRuns).toBe(1)

      batch(() => {
        setA(2)
        setB(20)
        legacy.set(200)
      })
      expect(obsInvalidations).toBe(1)
      expect(effectRuns).toBe(2)

      // untracked suppresses both reactive and legacy reads
      let untrackedRuns = 0
      createRenderEffect(() => {
        untracked(() => a() + legacy.get())
        untrackedRuns++
      })
      setA(3)
      legacy.set(300)
      expect(untrackedRuns).toBe(1)

      obs.clear()
      dispose()
    })
  })

  test("mergeProps and splitProps preserve getter laziness", () => {
    const [color, setColor] = createSignal("red")
    let reads = 0
    const source = {
      id: 1,
      get color() {
        reads++
        return color()
      },
      extra: "ok",
    }
    const merged = mergeProps({ color: "blue", size: 10 }, source)
    expect(reads).toBe(0)
    expect(merged.color).toBe("red")
    expect(merged.size).toBe(10)
    expect(reads).toBe(1)

    const [picked, rest] = splitProps(merged, ["color"])
    expect(reads).toBe(1)
    setColor("green")
    expect(picked.color).toBe("green")
    expect(rest.size).toBe(10)
    expect(rest.extra).toBe("ok")
  })

  test("ReactiveContext propagates and updates reactively across nested Providers", () => {
    const ThemeCtx = createReactiveContext("light")
    const [mode, setMode] = createSignal("dark")
    const seen: string[] = []

    createRoot(dispose => {
      ThemeCtx.Provider({
        get value() { return mode() },
        get children() {
          createRenderEffect(() => {
            seen.push(useReactiveContext(ThemeCtx))
          })
          return null
        },
      })
      expect(seen).toEqual(["dark"])
      setMode("high-contrast")
      expect(seen).toEqual(["dark", "high-contrast"])
      dispose()
    })
  })

  test("a re-run keeps, reorders and drops dependencies like a fresh run", () => {
    const [flag, setFlag] = createSignal(true)
    const [a, setA] = createSignal(1)
    const [b, setB] = createSignal(10)
    const seen: number[] = []

    createRoot(dispose => {
      createRenderEffect(() => {
        // A conditional branch, a repeated read and a changed read order across runs.
        seen.push(flag() ? a() + a() + b() : b() + a())
      })
      expect(seen).toEqual([12])
      setA(2)
      expect(seen).toEqual([12, 14])
      setFlag(false)
      expect(seen).toEqual([12, 14, 12])
      setA(3)
      expect(seen).toEqual([12, 14, 12, 13])
      setB(20)
      expect(seen).toEqual([12, 14, 12, 13, 23])
      setFlag(true)
      expect(seen).toEqual([12, 14, 12, 13, 23, 26])
      dispose()
      setA(9)
      setB(9)
      setFlag(false)
      expect(seen.length).toBe(6)
    })
  })

  test("a dependency an effect stopped reading no longer re-runs it", () => {
    const [flag, setFlag] = createSignal(true)
    const [a, setA] = createSignal(1)
    let runs = 0
    createRoot(dispose => {
      createRenderEffect(() => {
        runs++
        if (flag()) a()
      })
      expect(runs).toBe(1)
      setFlag(false)
      expect(runs).toBe(2)
      setA(2)
      expect(runs).toBe(2)
      dispose()
    })
  })

  test("an effect that writes a source it has not read again yet does not re-trigger itself", () => {
    const [source, setSource] = createSignal(0)
    const [trigger, setTrigger] = createSignal(0)
    let runs = 0
    createRoot(dispose => {
      createRenderEffect(() => {
        runs++
        // `source` was read by the first run only, so this write comes before the re-run reads it again.
        if (trigger() > 0) setSource(trigger())
        else source()
      })
      expect(runs).toBe(1)
      setTrigger(1)
      expect(runs).toBe(2)
      expect(source()).toBe(1)
      dispose()
    })
  })

  test("an effect that writes a source it already read re-runs", () => {
    const [count, setCount] = createSignal(0)
    const seen: number[] = []
    createRoot(dispose => {
      createRenderEffect(() => {
        const value = count()
        seen.push(value)
        if (value < 2) setCount(value + 1)
      })
      expect(seen).toEqual([0, 1, 2])
      dispose()
    })
  })

  test("an error during flushReactive resets scheduled flags on remaining queued effects", () => {
    const [step, setStep] = createSignal(0)
    let shouldThrow = true
    const seen: number[] = []

    createRoot(dispose => {
      createRenderEffect(() => {
        const value = step()
        if (value === 1 && shouldThrow) throw new Error("boom")
      })
      createRenderEffect(() => {
        seen.push(step())
      })
      expect(seen).toEqual([0])
      expect(() => setStep(1)).toThrow("boom")
      shouldThrow = false
      // The second effect was skipped when the first threw; it must still fire on subsequent updates.
      setStep(2)
      expect(seen).toEqual([0, 2])
      dispose()
    })
  })

  test("createSelector cleans up unsubscribed keys when an effect switches keys", () => {
    const [selected, setSelected] = createSignal("a")
    const [watched, setWatched] = createSignal("a")
    const seen: boolean[] = []

    createRoot(dispose => {
      const isSelected = createSelector(selected)
      createRenderEffect(() => {
        seen.push(isSelected(watched()))
      })
      expect(seen).toEqual([true])
      // Switch the effect from watching "a" to watching "b": changes involving only "a" must no longer trigger it.
      setWatched("b")
      expect(seen).toEqual([true, false])
      setSelected("c")
      expect(seen).toEqual([true, false])
      setSelected("b")
      expect(seen).toEqual([true, false, true])
      dispose()
    })
  })

  test("mergeProps supports reactive function sources and merges style objects lazily", () => {
    const [useAlt, setUseAlt] = createSignal(false)
    const a = { width: 10, opacity: 0.5, style: { fill: "surface", radius: 4 } }
    const b = { width: 20, style: { fill: "accent" } }
    const merged = mergeProps(() => (useAlt() ? b : a), { style: { radius: 8 } }) as {
      width: number
      opacity?: number
      style: { fill: string; radius: number }
    }
    const widths: number[] = []

    createRoot(dispose => {
      createRenderEffect(() => {
        widths.push(merged.width)
      })
      expect(widths).toEqual([10])
      expect(merged.opacity).toBe(0.5)
      expect(merged.style).toEqual({ fill: "surface", radius: 8 })
      expect("opacity" in merged).toBe(true)

      setUseAlt(true)
      expect(widths).toEqual([10, 20])
      expect(merged.opacity).toBeUndefined()
      expect("opacity" in merged).toBe(false)
      expect(merged.style).toEqual({ fill: "accent", radius: 8 })
      dispose()
    })
  })

  test("ReactiveContext.Provider evaluates its value getter once on mount", () => {
    const Ctx = createReactiveContext(0)
    const [value, setValue] = createSignal(1)
    let reads = 0
    createRoot(dispose => {
      Ctx.Provider({
        get value() {
          reads++
          return value()
        },
        get children() {
          expect(useReactiveContext(Ctx)).toBe(1)
          return null
        },
      })
      expect(reads).toBe(1)
      setValue(2)
      expect(reads).toBe(2)
      dispose()
    })
  })
})

describe("legacy signal bridge", () => {
  test("a write outside a batch marks every subscriber before an effect runs", () => {
    const source = legacySignal("a")
    const seen: string[] = []
    createRoot(() => {
      const direct = createMemo(() => source.get())
      const derived = createMemo(() => source.get() + "!")
      // Reads one memo that follows the signal and one that is read inside the effect itself.
      createRenderEffect(() => {
        direct()
        seen.push(derived())
      })
    })
    source.set("b")
    source.set("c")
    expect(seen).toEqual(["a!", "b!", "c!"])
  })
})
