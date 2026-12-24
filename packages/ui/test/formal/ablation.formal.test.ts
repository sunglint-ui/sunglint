import { expect, test } from "bun:test"
import { finiteTransitionBasis, modelCheck, type ModelCheckSpec } from "./model-checker"

const counter: ModelCheckSpec<number, number, { state: number }> = {
  name: "Counter",
  initial: 0,
  key: String,
  events: n => n < 2 ? [1] : [],
  step: (n, delta) => ({ state: n + delta }),
  invariants: [{
    name: "within-limit",
    check: n => n <= 2,
    fault: (n, delta) => ({ state: n + delta + 2 }),
  }],
}

test("a finite basis requires a unique correct result and an independent witness per law", () => {
  const results = [0, 1].flatMap(state => [false, true].map(wrote => ({ state, wrote })))
  const step = (s: number) => ({ state: 1 - s, wrote: s === 0 })
  const rules = [
    { name: "flip", check: (s: number, _: string, r: typeof results[number]) => r.state !== s },
    { name: "write", check: (s: number, _: string, r: typeof results[number]) => r.wrote === (s === 0) },
  ]
  const basis = (laws: typeof rules) => finiteTransitionBasis([0, 1], ["tick"], results, step, laws)
  const stats = modelCheck({ name: "Flip", initial: 0, events: () => ["tick"], step, transitionInvariants: basis(rules) })
  expect(stats.controls.map(c => c.alsoDetectedBy)).toEqual([undefined, undefined])
  expect(() => basis(rules.slice(1))).toThrow(/Unexpected admissible/)
  expect(() => basis([...rules, { ...rules[0], name: "copy" }])).toThrow(/No independent counterexample/)
  expect(() => basis([...rules, { name: "never", check: () => false }])).toThrow(/No admissible/)
})

test("baseline replay covers joins and loops using a shortest prefix and excludes mutants", () => {
  const traces: [readonly number[], number][] = []
  const model = { ...counter, events: (n: number) => n === 0 ? [1, 2] : n === 1 ? [1] : n === 2 ? [0] : [] }
  const stats = modelCheck(model, (path, result) => traces.push([path, result.state]))
  expect(traces).toEqual([[[1], 1], [[2], 2], [[1, 1], 2], [[2, 0], 2]])
  expect(traces.length).toBe(stats.transitions)
  expect(() => modelCheck(model, path => {
    if (path.at(-1) === 0) throw new Error("host disagrees")
  })).toThrow(/Replay failed: 2 -> 0/)
})

test("a repeated key cannot hide a failing successor or splice paths between distinct states", () => {
  const key = (n: number) => String(n % 2)
  expect(() => modelCheck({ ...counter, key,
    invariants: [{ ...counter.invariants![0], check: n => n < 2 }],
  })).toThrow(/within-limit[\s\S]*init -> 0\s+1 -> 1\s+1 -> 0/)
  expect(() => modelCheck({ ...counter, key })).toThrow(/key collision/)
})

test("ablation isolates the target even if a different property would fail first", () => {
  const limit = counter.invariants![0]
  const { controls } = modelCheck({ ...counter,
    invariants: [limit, { ...limit, name: "also-bounded" }],
    liveness: [{
      name: "reaches-two", goal: n => n === 2, fair: () => true,
      fault: n => ({ state: n }),
    }],
  })
  expect(controls.map(c => [c.property, c.alsoDetectedBy])).toEqual([
    ["within-limit", "also-bounded"], ["also-bounded", "within-limit"], ["reaches-two", undefined],
  ])
  expect(controls[2].counterexample).toContain("--- cycle ---")
})

test("a vacuous check, an inert fault or a broken model never counts as detection", () => {
  const limit = counter.invariants![0]
  for (const rule of [{ ...limit, check: () => true }, { ...limit, fault: () => undefined }]) {
    expect(() => modelCheck({ ...counter, invariants: [rule] })).toThrow(/within-limit.*survived/)
  }
  expect(() => modelCheck({ ...counter, invariants: [
    { ...limit, fault: () => { throw new Error("broken injector") } },
  ] })).toThrow("broken injector")
  expect(() => modelCheck({ ...counter, invariants: [] })).toThrow(/no properties/)
  expect(() => modelCheck({ ...counter, invariants: [limit, limit] })).toThrow(/duplicate property/)
  expect(() => modelCheck({ ...counter, maxStates: 3, invariants: [
    { ...limit, check: () => true, fault: n => ({ state: n - 1 }) },
  ] })).toThrow(/maxStates/)
})

test("a liveness failure includes the trigger, fair prefix and terminal deadlock", () => {
  // BFS reaches 3 directly. Only 0 -> 1 -> 2 -> 3 demonstrates the obligation starting at 1.
  const { controls } = modelCheck({
    ...counter, invariants: [],
    events: n => n === 0 ? [3, 1] : n < 4 ? [1] : [],
    liveness: [{
      name: "drains", when: n => n === 1, goal: n => n === 4, fair: () => true,
      fault: n => n === 3 ? { state: 5 } : undefined,
    }],
  })
  expect(controls[0].counterexample).toMatch(/deadlocked[\s\S]*init -> 0\s+1 -> 1\s+1 -> 2\s+1 -> 3\s+1 -> 5/)
})
