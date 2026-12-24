/**
 * Deterministic delta-debugging (ddmin) trace shrinker.
 * Reduces any failing event history to a 1-minimal counterexample for permanent regression tests.
 */
export function shrinkTrace<Event>(
  trace: readonly Event[],
  fails: (candidate: readonly Event[]) => boolean,
): Event[] {
  let current = [...trace]
  if (current.length <= 1 || !fails(current)) return current

  let granularity = 2
  while (current.length >= 2) {
    const chunkSize = Math.ceil(current.length / granularity)
    let reduced = false

    // Try individual subsets first (fast drop when only a small slice matters).
    for (let i = 0; i < current.length; i += chunkSize) {
      const subset = current.slice(i, i + chunkSize)
      if (subset.length < current.length && fails(subset)) {
        current = subset
        granularity = 2
        reduced = true
        break
      }
    }
    if (reduced) continue

    // Try complements (removing one chunk at a time).
    for (let i = 0; i < current.length; i += chunkSize) {
      const complement = [...current.slice(0, i), ...current.slice(i + chunkSize)]
      if (complement.length > 0 && complement.length < current.length && fails(complement)) {
        current = complement
        granularity = Math.max(granularity - 1, 2)
        reduced = true
        break
      }
    }
    if (reduced) continue

    if (granularity >= current.length) break
    granularity = Math.min(current.length, granularity * 2)
  }
  return current
}

/** Exhaustively verifies Join-Semilattice laws over a finite sample domain. */
export function verifySemilattice<T>(
  name: string,
  values: readonly T[],
  join: (a: T, b: T) => T,
  equals: (a: T, b: T) => boolean = Object.is,
  bottom?: T,
): void {
  if (!Array.isArray(values) || !values.length) throw new Error(`[${name}] Expected a non-empty sample domain`)
  for (let i = 0; i < values.length; i++) {
    const a = values[i]
    if (!equals(join(a, a), a)) {
      throw new Error(`[${name}] Idempotence failed for ${JSON.stringify(a)}`)
    }
    if (bottom !== undefined) {
      if (!equals(join(bottom, a), a) || !equals(join(a, bottom), a)) {
        throw new Error(`[${name}] Bottom identity failed for ${JSON.stringify(a)}`)
      }
    }
    for (let j = 0; j < values.length; j++) {
      const b = values[j]
      if (!equals(join(a, b), join(b, a))) {
        throw new Error(`[${name}] Commutativity failed for (${JSON.stringify(a)}, ${JSON.stringify(b)})`)
      }
      for (let k = 0; k < values.length; k++) {
        const c = values[k]
        if (!equals(join(join(a, b), c), join(a, join(b, c)))) {
          throw new Error(
            `[${name}] Associativity failed for (${JSON.stringify(a)}, ${JSON.stringify(b)}, ${JSON.stringify(c)})`,
          )
        }
      }
    }
  }
}

/** Exhaustively verifies Monoid laws (identity + associativity) over a finite sample domain. */
export function verifyMonoid<T>(
  name: string,
  values: readonly T[],
  combine: (a: T, b: T) => T,
  empty: T,
  equals: (a: T, b: T) => boolean = Object.is,
): void {
  if (!Array.isArray(values) || !values.length) throw new Error(`[${name}] Expected a non-empty sample domain`)
  for (let i = 0; i < values.length; i++) {
    const a = values[i]
    if (!equals(combine(empty, a), a) || !equals(combine(a, empty), a)) {
      throw new Error(`[${name}] Monoid identity failed for ${JSON.stringify(a)}`)
    }
    for (let j = 0; j < values.length; j++) {
      const b = values[j]
      for (let k = 0; k < values.length; k++) {
        const c = values[k]
        if (!equals(combine(combine(a, b), c), combine(a, combine(b, c)))) {
          throw new Error(
            `[${name}] Monoid associativity failed for (${JSON.stringify(a)}, ${JSON.stringify(b)}, ${JSON.stringify(c)})`,
          )
        }
      }
    }
  }
}
