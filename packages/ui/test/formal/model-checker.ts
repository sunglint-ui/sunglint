import { isDeepStrictEqual } from "node:util"

/** A negative control perturbs the real outcome of a reachable edge. Unmatched edges stay unchanged. */
interface Rule<S, E, R> {
  readonly name: string
  fault(from: S, event: E, result: R): R | undefined
}

type Verdict = boolean | string
type Invariant<S, E, R> = Rule<S, E, R> & { check(state: S): Verdict }
type Transition<S, E, R> = Rule<S, E, R> & { check(from: S, event: E, result: R): Verdict }
type Liveness<S, E, R> = Rule<S, E, R> & {
  when?(state: S): boolean
  goal(state: S): boolean
  /** Select progress edges from the same event domain used for safety. */
  fair(state: S, event: E): boolean
}

export interface ModelCheckSpec<S, E, R extends { readonly state: S }> {
  readonly name: string
  readonly initial: S
  readonly events: (state: S) => readonly E[]
  readonly step: (state: S, event: E) => R
  /** Explicit finite abstraction, applied only after checking the concrete successor. */
  readonly normalize?: (state: S) => S
  readonly key?: (state: S) => string
  readonly invariants?: readonly Invariant<S, E, R>[]
  readonly transitionInvariants?: readonly Transition<S, E, R>[]
  readonly liveness?: readonly Liveness<S, E, R>[]
  readonly formatEvent?: (event: E) => string
  readonly maxStates?: number
}

/**
 * For a finite result domain, prove that the local laws admit exactly the production
 * result at each input. A result rejected by just one law witnesses its necessity.
 * modelCheck also requires that each witness can be reached from the initial state.
 */
export function finiteTransitionBasis<S, E, R extends { readonly state: S }>(
  states: readonly S[], events: readonly E[], results: readonly R[],
  step: (from: S, event: E) => R,
  laws: readonly Pick<Transition<S, E, R>, "name" | "check">[],
): Transition<S, E, R>[] {
  const witnesses = new Map<string, { from: S; event: E; result: R }>()
  for (const from of states) for (const event of events) {
    const actual = step(from, event)
    let matched = false
    for (const result of results) {
      const failures = laws.filter(law => law.check(from, event, result) !== true)
      if (!failures.length) {
        if (matched || !isDeepStrictEqual(actual, result)) {
          throw new Error("Unexpected admissible transition " + JSON.stringify({ from, event, result, actual }))
        }
        matched = true
      } else if (failures.length === 1 && !witnesses.has(failures[0].name)) {
        witnesses.set(failures[0].name, { from, event, result })
      }
    }
    if (!matched) throw new Error("No admissible transition " + JSON.stringify({ from, event, actual }))
  }
  return laws.map(law => {
    const witness = witnesses.get(law.name)
    if (!witness) throw new Error("No independent counterexample for " + law.name)
    return {
      ...law,
      fault: (s, e) => isDeepStrictEqual(s, witness.from) && isDeepStrictEqual(e, witness.event) ? witness.result : undefined,
    }
  })
}

interface ParentEdge<Event> {
  readonly from: number
  readonly event: Event
}

class Violation extends Error {
  constructor(readonly property: { name: string }, message: string) { super(message) }
}

/**
 * First verify production. Then run each fault with its target alone and with
 * just that target removed. An unrelated failure cannot satisfy the control.
 */
export function modelCheck<S, E, R extends { readonly state: S }>(
  spec: ModelCheckSpec<S, E, R>,
  replay?: (trace: readonly E[], result: R) => void,
) {
  const properties = [...(spec.invariants ?? []), ...(spec.transitionInvariants ?? []), ...(spec.liveness ?? [])]
  if (!properties.length) throw new Error(`[${spec.name}] no properties to check`)
  const names = new Set<string>()
  for (const rule of properties) {
    if (names.has(rule.name)) throw new Error(`[${spec.name}] duplicate property "${rule.name}"`)
    names.add(rule.name)
  }
  const stats = explore(spec, replay)
  const controls = properties.map(target => {
    function probe(only: boolean) {
      const keep = (rule: Rule<S, E, R>) => (rule === target) === only
      try {
        explore({
          ...spec,
          step(s, e) {
            const result = spec.step(s, e)
            return target.fault(s, e, result) ?? result
          },
          invariants: spec.invariants?.filter(keep),
          transitionInvariants: spec.transitionInvariants?.filter(keep),
          liveness: spec.liveness?.filter(keep),
        })
      } catch (error) {
        if (error instanceof Violation) return error
        throw error
      }
    }
    const detected = probe(true)
    if (detected?.property !== target) throw new Error(`[${spec.name}] fault for "${target.name}" survived`)
    return { property: target.name, counterexample: detected.message, alsoDetectedBy: probe(false)?.property.name }
  })
  if (process.env.SUNGLINT_ABLATION_REPORT === "1") {
    process.stdout.write(JSON.stringify({ model: spec.name, ...stats, controls }) + "\n")
  }
  return { ...stats, controls }
}

/** BFS over finite, immutable data states, followed by SCC checks on the same graph. */
function explore<State, Event, R extends { readonly state: State }>(
  spec: ModelCheckSpec<State, Event, R>,
  replay?: (trace: readonly Event[], result: R) => void,
) {
  const maxStates = spec.maxStates ?? 200_000
  const formatEvent = spec.formatEvent ?? (event => JSON.stringify(event))
  const key = spec.key ?? (state => JSON.stringify(state) ?? "undefined")
  const keyToId = new Map<string, number>()
  const states: State[] = []
  const keys: string[] = []
  const parents: (ParentEdge<Event> | undefined)[] = []
  const edges: { event: Event; to: number }[][] = []

  const traceTo = (id: number, progress?: (ParentEdge<Event> | undefined)[]): string[] => {
    const steps: string[] = []
    let cur = id
    // Walk back to a trigger along fair edges before taking its BFS prefix.
    for (const path of [progress, parents]) {
      while (path?.[cur]) {
        const edge = path[cur]!
        steps.push(`${formatEvent(edge.event)} -> ${keys[cur]}`)
        cur = edge.from
      }
    }
    return [`init -> ${keys[0]}`, ...steps.reverse()]
  }

  const register = (raw: State, parent?: ParentEdge<Event>): number => {
    const trace = () => parent
      ? [...traceTo(parent.from), `${formatEvent(parent.event)} -> ${key(raw)}`]
      : [`init -> ${key(raw)}`]
    // Check the actual incoming path even if its key was visited earlier.
    for (const inv of spec.invariants ?? []) {
      const result = inv.check(raw)
      if (result !== true) throw new Violation(inv,
        `[${spec.name}] Safety "${inv.name}" violated (${result})\nShortest trace:\n  ${trace().join("\n  ")}`)
    }
    const state = spec.normalize ? spec.normalize(raw) : raw
    const k = key(state)
    const existing = keyToId.get(k)
    if (existing !== undefined) {
      if (!isDeepStrictEqual(states[existing], state)) {
        throw new Error(`[${spec.name}] key collision for ${k}\n  ${traceTo(existing).join("\n  ")} -> ${JSON.stringify(states[existing])}` +
          `\nvs\n  ${trace().join("\n  ")} -> ${JSON.stringify(state)}`)
      }
      return existing
    }
    const id = states.length
    if (id >= maxStates) throw new Error(`[${spec.name}] State space exceeded maxStates=${maxStates}`)
    keyToId.set(k, id)
    states.push(state)
    keys.push(k)
    parents.push(parent)
    edges.push([])
    return id
  }

  register(spec.initial)
  let transitions = 0
  for (let id = 0; id < states.length; id++) {
    const state = states[id]
    for (const event of spec.events(state)) {
      const result = spec.step(state, event)
      transitions++
      for (const inv of spec.transitionInvariants ?? []) {
        const verdict = inv.check(state, event, result)
        if (verdict !== true) throw new Violation(inv,
          `[${spec.name}] Transition "${inv.name}" violated (${verdict})\nPrefix:\n  ${traceTo(id).join("\n  ")}\n` +
          `Failing step: ${formatEvent(event)} -> ${JSON.stringify(result)}`)
      }
      edges[id].push({ event, to: register(result.state, { from: id, event }) })
      // Check every baseline edge, including joins and loops. Mutants never drive the real host.
      if (replay) {
        const trace = [event]
        for (let cur = id; parents[cur];) {
          const parent = parents[cur]!
          trace.push(parent.event)
          cur = parent.from
        }
        trace.reverse()
        try {
          replay(trace, result)
        } catch (cause) {
          throw new Error(`[${spec.name}] Replay failed: ${trace.map(formatEvent).join(" -> ")}\n${cause}`, { cause })
        }
      }
    }
  }

  // A reachable non-goal deadlock or a fair cycle violates termination.
  const livenessList = spec.liveness ?? []
  for (const prop of livenessList) {
    const n = states.length
    const isGoal = states.map(state => prop.goal(state))
    const fairNext = edges.map((out, id) => isGoal[id] ? [] : out.filter(edge => prop.fair(states[id], edge.event)))
    const progress: (ParentEdge<Event> | undefined)[] = []
    // Collect all non-goal states reachable under fair moves from states matching `when`.
    const active = new Uint8Array(n)
    const queue: number[] = []
    for (let id = 0; id < n; id++) {
      if (isGoal[id]) continue
      if (prop.when && !prop.when(states[id])) continue
      active[id] = 1
      queue.push(id)
    }
    for (let q = 0; q < queue.length; q++) {
      const u = queue[q]
      const nexts = fairNext[u]
      if (nexts.length === 0) {
        throw new Violation(prop,
          `[${spec.name}] Liveness "${prop.name}" deadlocked (no fair events before goal)\nCounterexample:\n  ${traceTo(u, progress).join("\n  ")}`,
        )
      }
      for (let i = 0; i < nexts.length; i++) {
        const v = nexts[i].to
        if (!isGoal[v] && !active[v]) {
          active[v] = 1
          progress[v] = { from: u, event: nexts[i].event }
          queue.push(v)
        }
      }
    }

    // Tarjan SCC on active `!goal` nodes: any SCC with a cycle (size > 1 or self-loop) violates termination.
    const index = new Int32Array(n).fill(-1)
    const lowlink = new Int32Array(n)
    const onStack = new Uint8Array(n)
    const stack: number[] = []
    let nextIndex = 0

    const findCycleInScc = (members: Set<number>): string[] => {
      const start = members.values().next().value as number
      // BFS from `start` back to `start` inside `members` for a shortest cycle.
      const prev = new Map<number, { from: number; event: Event }>()
      const bfs: number[] = [start]
      for (let i = 0; i < bfs.length; i++) {
        const u = bfs[i]
        for (const edge of fairNext[u]) {
          if (!members.has(edge.to)) continue
          if (edge.to === start) {
            const cycle: string[] = [`${formatEvent(edge.event)} -> ${keys[start]}`]
            let cur = u
            while (cur !== start) {
              const p = prev.get(cur)!
              cycle.push(`${formatEvent(p.event)} -> ${keys[cur]}`)
              cur = p.from
            }
            cycle.reverse()
            return [...traceTo(start, progress), "--- cycle ---", ...cycle]
          }
          if (!prev.has(edge.to)) {
            prev.set(edge.to, { from: u, event: edge.event })
            bfs.push(edge.to)
          }
        }
      }
      return traceTo(start, progress)
    }

    const strongConnect = (root: number): void => {
      // Iterative Tarjan to avoid call-stack overflow on deep state graphs.
      const frames: { u: number; edgeIndex: number }[] = [{ u: root, edgeIndex: 0 }]
      index[root] = lowlink[root] = nextIndex++
      stack.push(root)
      onStack[root] = 1

      while (frames.length > 0) {
        const frame = frames[frames.length - 1]
        const { u } = frame
        const nexts = fairNext[u]
        if (frame.edgeIndex < nexts.length) {
          const v = nexts[frame.edgeIndex++].to
          if (!active[v]) continue
          if (index[v] === -1) {
            index[v] = lowlink[v] = nextIndex++
            stack.push(v)
            onStack[v] = 1
            frames.push({ u: v, edgeIndex: 0 })
          } else if (onStack[v]) {
            if (index[v] < lowlink[u]) lowlink[u] = index[v]
          }
        } else {
          frames.pop()
          if (frames.length > 0) {
            const parent = frames[frames.length - 1].u
            if (lowlink[u] < lowlink[parent]) lowlink[parent] = lowlink[u]
          }
          if (lowlink[u] === index[u]) {
            const scc = new Set<number>()
            while (true) {
              const w = stack.pop()!
              onStack[w] = 0
              scc.add(w)
              if (w === u) break
            }
            const hasCycle = scc.size > 1 || fairNext[u].some(edge => edge.to === u)
            if (hasCycle) {
              throw new Violation(prop,
                `[${spec.name}] Liveness "${prop.name}" violated by fair cycle without reaching goal\nCounterexample:\n  ${findCycleInScc(scc).join("\n  ")}`,
              )
            }
          }
        }
      }
    }

    for (let id = 0; id < n; id++) {
      if (active[id] && index[id] === -1) strongConnect(id)
    }
  }

  return {
    states: states.length,
    transitions,
    livenessProperties: livenessList.length,
  }
}
