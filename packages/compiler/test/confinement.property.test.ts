import { describe, expect, test } from "bun:test"
import { random } from "../../ui/test/harness"
import { compileLiveTsx, createSnippetGuard, SnippetTimeoutError, type SnippetGuard } from "../src/browser"

type Exports = Record<string, (...args: unknown[]) => unknown>

function load(source: string, sandbox: "none" | "strict", guard?: SnippetGuard): Exports {
  const compiled = compileLiveTsx(source, { sandbox })
  if (!compiled.ok) throw new Error(`${compiled.diagnostics.map(d => d.message).join("; ")}\n${source}`)
  const run = compiled.evaluate(() => undefined, guard)
  if (!run.ok) throw new Error(run.diagnostic.message)
  return run.exports as Exports
}

const refusal = (source: string) => {
  const compiled = compileLiveTsx(source, { sandbox: "strict" })
  return compiled.ok ? undefined : compiled.diagnostics[0]
}

/** Random programs over the constructs that confinement rewrites: loops, every function form, computed keys. */
function program(seed: number): string {
  const next = random(seed)
  let labels = 0
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]
  const value = (depth: number): string => {
    if (depth <= 0) return pick(["i", "s", "1", "2", "xs[i % 3]", `o[k]`, `o["b"]`])
    const a = () => value(depth - 1)
    return pick([
      () => `(${a()} + ${a()})`,
      () => `(${a()} % 7)`,
      () => `xs[(${a()}) % 3 | 0]`,
      () => `o[["a", "b"][(${a()}) & 1]]`,
      () => `(x => ${a()} + x)(${a()})`,
      () => `(x => y => x * 2 + y + ${a()})(1)(${a()})`,
      () => `(function (x) { return this === undefined ? x + arguments.length : 0 })(${a()})`,
      () => `new Box(${a()}).twice`,
      () => `Box.make(${a()}).read("n")`,
      () => `[...count(3)].reduce((t, x) => t + x, ${a()})`,
      () => `(({ [k]: v, ...rest }) => v + rest.b)({ a: ${a()}, b: 3 })`,
      () => `(() => { try { if ((${a()}) % 2) throw new RangeError("odd"); return 1 } catch (e) { return e.message.length } finally { s++ } })()`,
    ])()
  }
  const statement = (depth: number): string => {
    if (depth <= 0) return `s += ${value(2)};`
    const body = () => statement(depth - 1)
    return pick([
      () => `for (let i = 0; i < 3; i++) { ${body()} }`,
      () => `for (let i = 0; i < 3; i++) ${body()}`,
      () => `for (const i of xs) { if (i === 2) continue; ${body()} }`,
      () => `for (const key in o) s += o[key];`,
      () => `{ let i = 0; while (i++ < 3) ${body()} }`,
      () => `{ let i = 3; do { ${body()} } while (--i) }`,
      () => {
        const label = `outer${labels++}`
        return `${label}: for (let i = 0; i < 4; i++) { for (;;) { ${body()} if (i > 1) break ${label}; continue ${label} } }`
      },
      () => `if (s % 2) { ${body()} } else ${body()}`,
      () => `s += await later(${value(1)});`,
      () => `await Promise.all(xs.map(async i => { ${body()} }));`,
      () => `await (async function () { "use strict"; ${body()} })();`,
    ])()
  }
  return `
class Box {
  static make(n) { return new Box(n) }
  static async ["wa" + "it"](n) { return new Box(await n) }
  constructor(n) { this.n = n }
  get twice() { return this.n * 2 }
  read(key) { return this[key] }
}
function* count(n) { for (let i = 0; i < n; i++) yield i }
const later = async x => (await 0, x + 1)
export async function main() {
  let s = 0, i = 0
  const k = "a", xs = [1, 2, 3], o = { a: 1, b: 2 }, waits = { a: 1, async wait(x) { return (await x) + this.a } }
  ${Array.from({ length: 4 }, () => statement(2)).join("\n  ")}
  s += await waits.wait(2) + (await Box.wait(3)).n
  return s
}`
}

describe("confined code", () => {
  test("random programs compute the same result as unconfined ones", async () => {
    for (let seed = 1; seed <= 150; seed++) {
      const source = program(seed)
      const [plain, confined] = await Promise.all([load(source, "none").main(), load(source, "strict").main()])
      if (!Object.is(plain, confined)) throw new Error(`seed ${seed}: ${String(plain)} became ${String(confined)}\n${source}`)
    }
  })

  test("a banned property is refused however its name is built", () => {
    const run = load(`
export const read = (target, key) => target[key]
export const optional = (target, key) => target?.[key]
export const pattern = (target, key) => { const { [key]: found } = target; return found }
export const assigned = (target, key) => { let found; ({ [key]: found } = target); return found }
export const write = (target, key) => { target[key] = 1 }`, "strict")
    const names = ["constructor", "__proto__", "prototype", "getPrototypeOf", "defineProperty", "prepareStackTrace"]
    for (const name of names) {
      // An object can answer differently each time it is asked for its name.
      let asked = 0
      const shifty = { toString: () => asked++ === 0 ? name : "length" }
      const honest = { toString: () => asked++ === 0 ? "length" : name }
      for (const access of Object.values(run)) {
        expect(() => access(() => 1, name)).toThrow("not allowed")
        asked = 0
        expect(() => access(() => 1, shifty)).toThrow("not allowed")
        asked = 0
        expect(() => access([], honest)).not.toThrow()
      }
    }
    expect(run.read([7], 0)).toBe(7)
    expect(run.read({ [Symbol.iterator]: 3 }, Symbol.iterator)).toBe(3)
  })

  test("only listed globals are reachable, so an unknown platform global stays out", () => {
    const platform = Object.getOwnPropertyNames(globalThis).filter(name => /^[A-Za-z_$][\w$]*$/.test(name))
    const reachable = platform.filter(name => refusal(`export const value = () => ${name}`) === undefined)
    for (const name of ["process", "Bun", "fetch", "globalThis", "Function", "eval", "Reflect", "Proxy", "Worker", "postMessage", "MessageChannel", "Request"]) {
      expect(reachable).not.toContain(name)
    }
    expect(reachable).toContain("Math")
    expect(refusal(`export const value = () => someFutureGlobal`)?.message).toBe("someFutureGlobal is not defined.")
  })

  test("the names confinement writes cannot be spelled or shadowed", () => {
    for (const name of ["__sunglint_guard", "__sunglint_s", "__sunglint_import"]) {
      expect(refusal(`export const f = () => ${name}`)?.stage).toBe("sandbox")
      expect(refusal(`export const f = ${name} => 1`)?.stage).toBe("sandbox")
      expect(refusal(`const ${name} = 1\nexport default ${name}`)?.stage).toBe("sandbox")
    }
  })

  test("host built-ins cannot be changed", () => {
    for (const source of ["Math.random = () => 0", "delete JSON.parse", "Array.from.x++", "Error.stackTraceLimit = 0"]) {
      expect(refusal(`export default () => { ${source} }`)?.stage).toBe("sandbox")
    }
  })
})

/** The guard's machine, checked against a model over random event sequences. */
test("timers exist only while a guard is running", () => {
  const { setTimeout: realSet, clearTimeout: realClear } = globalThis
  for (let seed = 1; seed <= 300; seed++) {
    const next = random(seed)
    const live = new Map<number, () => void>()
    let ids = 0, clock = 0
    globalThis.setTimeout = ((run: () => void) => { live.set(++ids, run); return ids }) as never
    globalThis.clearTimeout = ((id: number) => { live.delete(id) }) as never
    try {
      const guard = createSnippetGuard({ budgetMs: 10, now: () => clock, inComputation: () => false })
      const spin = () => { for (;;) { clock++; guard.tick() } }
      let phase: SnippetGuard["phase"] = "running"
      const pending = new Set<number>()
      for (let step = 0; step < 30; step++) {
        const event = Math.floor(next() * 6)
        if (event <= 1) {
          const id = guard.globals.setTimeout(event === 0 ? () => {} : spin, 1)
          if (phase === "running") pending.add(id)
          else expect(id).toBe(0)
        } else if (event === 2 && pending.size) {
          const id = [...pending][Math.floor(next() * pending.size)]
          guard.globals.clearTimeout(id)
          pending.delete(id)
        } else if (event === 3 && live.size) {
          // Timers fire in any order. A spinning one halts the guard and takes the others with it.
          const index = Math.floor(next() * live.size)
          const [hostId, run] = [...live][index]
          live.delete(hostId)
          const before = guard.pendingTimers
          run()
          if (guard.phase === "halted") {
            phase = "halted"
            pending.clear()
          } else if (guard.pendingTimers < before) pending.delete([...pending][index])
        } else if (event === 4) {
          guard.restart()
          if (phase !== "disposed") phase = "running"
          pending.clear()
        } else if (event === 5 && next() < 0.2) {
          guard.dispose()
          phase = "disposed"
          pending.clear()
        }
        expect(guard.phase).toBe(phase)
        expect(guard.pendingTimers).toBe(pending.size)
        expect(live.size).toBe(pending.size)
        if (phase === "halted") expect(() => guard.enter()).toThrow(SnippetTimeoutError)
      }
    } finally {
      globalThis.setTimeout = realSet
      globalThis.clearTimeout = realClear
    }
  }
})

test("work inside one call shares a budget, and separate calls do not add up", () => {
  let clock = 0
  const guard = createSnippetGuard({ budgetMs: 100, now: () => clock })
  const run = load(`export const work = (step, turns) => { for (let i = 0; i < turns; i++) step() }`, "strict", guard)
  for (let i = 0; i < 50; i++) run.work(() => { clock += 0.5 }, 150)
  expect(clock).toBeGreaterThan(1000)
  expect(guard.phase).toBe("running")
  expect(() => run.work(() => { clock += 5 }, 1000)).toThrow(SnippetTimeoutError)
  expect(guard.phase).toBe("halted")
  expect(() => run.work(() => {}, 1)).toThrow(SnippetTimeoutError)
  guard.restart()
  expect(() => run.work(() => {}, 1)).not.toThrow()
})

test("a timer refuses source text", () => {
  const run = load(`export const go = code => setTimeout(code, 0)`, "strict")
  expect(() => run.go("globalThis.leaked = 1")).toThrow("needs a function")
})
