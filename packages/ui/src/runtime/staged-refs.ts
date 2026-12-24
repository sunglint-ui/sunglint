/**
 * Axiom A4 (Two-Phase Retain-Before-Release Conservation) reusable transaction primitive.
 *
 * Unifies the retain-new -> atomic-commit -> release-old / reverse-order-abort protocol
 * shared across resource residency, glyph runs, external draws, and slot staging:
 *   1. `retain(key)` acquires new references into a staging suffix;
 *   2. `commit(previous)` publishes the staged set and ONLY THEN releases `previous` (so shared keys
 *      never dip to refcount 0 mid-swap);
 *   3. `abort()` releases every staged reference in strict LIFO reverse acquisition order, leaving
 *      `previous` intact.
 */
export interface RefLifecycle<K> {
  readonly retain: (key: K) => void
  readonly release: (key: K) => void
}

export class StagedRefs<K> {
  private readonly staged: K[] = []

  constructor(private readonly lifecycle: RefLifecycle<K>) {}

  get length(): number {
    return this.staged.length
  }

  /** Acquire one reference into the staged suffix. */
  retain(key: K): void {
    this.lifecycle.retain(key)
    this.staged.push(key)
  }

  /**
   * Two-phase commit: snapshot the newly retained set, release `previous` AFTER new refs are active,
   * and clear the staging buffer.
   */
  commit(previous?: readonly K[]): K[] {
    const next = this.staged.slice()
    this.staged.length = 0
    if (previous) {
      for (let i = 0; i < previous.length; i++) {
        this.lifecycle.release(previous[i])
      }
    }
    return next
  }

  /** Reverse-order (LIFO) abort rollback releasing only the uncommitted staged suffix. */
  abort(): void {
    for (let i = this.staged.length - 1; i >= 0; i--) {
      this.lifecycle.release(this.staged[i])
    }
    this.staged.length = 0
  }
}

/**
 * Execute `stageFn` under an Axiom A4 two-phase retain-before-release transaction.
 * On success, commits and releases `previous`; on any thrown error, rolls back the staged suffix
 * in reverse acquisition order and rethrows without touching `previous`.
 */
export function runStagedRefs<K>(
  lifecycle: RefLifecycle<K>,
  previous: readonly K[] | undefined,
  stageFn: (tx: StagedRefs<K>) => void,
): K[] {
  const tx = new StagedRefs<K>(lifecycle)
  try {
    stageFn(tx)
    return tx.commit(previous)
  } catch (error) {
    tx.abort()
    throw error
  }
}
