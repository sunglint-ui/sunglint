import { expect, test } from "bun:test"
import { TwoGenLineCache } from "../../src/text/two-gen-cache"
import { modelCheck } from "../../../ui/test/formal/model-checker"

// ─────────────────────────────────────────────────────────────────────────────
// Formal Model #50: WebTwoTierTextCache (Axioms A4 + A1 · Track 1)
// Exhaustive BFS + non-vacuous negative ablation controls over the Tier-1
// per-font Two-Generation Line Cache with deferred placement admission:
//
//   WT-1 (CurrZeroWriteHit):
//     Hitting `curr` returns the fresh value with zero mutation, zero rotation,
//     and zero Canvas measurement.
//   WT-2 (PrevPromotion):
//     Hitting `prev` returns the fresh value with zero measurement; outside
//     placement it promotes the key into `curr`; inside placement it preserves
//     the stable snapshot without mutating `curr`/`prev`.
//   WT-3 (BoundedTwoGenRotation):
//     `|curr| <= CAP` and `|prev| <= CAP`; rotating a full `curr` preserves the
//     prior generation in `prev` rather than wiping both generations.
//   WT-4 (LongLineBypass):
//     Lines exceeding `maxLineLen` bypass the cache completely (always measure,
//     never mutate `curr`/`prev`/`pending`, never trigger rotation).
//   WT-5 (FontEpochAtomicInvalidation):
//     Bumping `fontEpoch` atomically invalidates `curr`, `prev`, and `pending`
//     so no read ever returns an entry from a stale `fontEpoch`.
//   WT-6 (DeferredAdmissionNoSelfEviction):
//     During `inPlacement`, misses stage into `pending` without mutating `curr`
//     or `prev` (so entries live at placement start cannot be self-evicted);
//     `abortPlacement` discards `pending`; `commitPlacement` atomically admits
//     `pending` into `(curr, prev)` and ends placement.
// ─────────────────────────────────────────────────────────────────────────────

const CAP = 2
const SHORT_KEYS = [0, 1, 2] as const
const LONG_KEY = 3

type ShortKey = (typeof SHORT_KEYS)[number]
type CacheEvent =
  | { readonly kind: "get"; readonly key: ShortKey }
  | { readonly kind: "getLong" }
  | { readonly kind: "beginPlacement" }
  | { readonly kind: "commitPlacement" }
  | { readonly kind: "abortPlacement" }
  | { readonly kind: "bumpFontEpoch" }

interface TwoGenState {
  readonly curr: readonly ShortKey[]
  readonly prev: readonly ShortKey[]
  readonly pending: readonly ShortKey[]
  readonly fontEpoch: 0 | 1
  readonly residentEpoch: 0 | 1
  readonly inPlacement: boolean
}

interface TwoGenResult {
  readonly state: TwoGenState
  readonly hitTier: "curr" | "prev" | "pending" | "miss" | "bypass" | "none"
  readonly measured: boolean
  readonly wroteCurr: boolean
  readonly rotated: boolean
  readonly returnedEpoch: 0 | 1 | undefined
}

function insertIntoTwoGen(
  curr: readonly ShortKey[],
  prev: readonly ShortKey[],
  key: ShortKey,
): { curr: readonly ShortKey[]; prev: readonly ShortKey[]; rotated: boolean } {
  if (curr.includes(key)) return { curr, prev, rotated: false }
  const nextPrev = prev.filter(k => k !== key)
  if (curr.length >= CAP) {
    // Smooth two-generation rotation: demote full `curr` to `prev`, start fresh `curr` with `key`.
    return { curr: [key], prev: curr, rotated: true }
  }
  return { curr: [...curr, key], prev: nextPrev, rotated: false }
}

function stepTwoGenCache(s: TwoGenState, ev: CacheEvent): TwoGenResult {
  switch (ev.kind) {
    case "getLong":
      return {
        state: s,
        hitTier: "bypass",
        measured: true,
        wroteCurr: false,
        rotated: false,
        returnedEpoch: s.fontEpoch,
      }

    case "beginPlacement":
      return {
        state: { ...s, inPlacement: true },
        hitTier: "none",
        measured: false,
        wroteCurr: false,
        rotated: false,
        returnedEpoch: undefined,
      }

    case "abortPlacement":
      return {
        state: { ...s, inPlacement: false, pending: [] },
        hitTier: "none",
        measured: false,
        wroteCurr: false,
        rotated: false,
        returnedEpoch: undefined,
      }

    case "commitPlacement": {
      let curr = s.curr
      let prev = s.prev
      let rotated = false
      for (const k of s.pending) {
        const res = insertIntoTwoGen(curr, prev, k)
        curr = res.curr
        prev = res.prev
        rotated ||= res.rotated
      }
      return {
        state: { ...s, curr, prev, pending: [], inPlacement: false, residentEpoch: s.fontEpoch },
        hitTier: "none",
        measured: false,
        wroteCurr: s.pending.length > 0,
        rotated,
        returnedEpoch: undefined,
      }
    }

    case "bumpFontEpoch": {
      const nextEpoch: 0 | 1 = s.fontEpoch === 0 ? 1 : 0
      return {
        state: {
          curr: [],
          prev: [],
          pending: [],
          fontEpoch: nextEpoch,
          residentEpoch: nextEpoch,
          inPlacement: s.inPlacement,
        },
        hitTier: "none",
        measured: false,
        wroteCurr: false,
        rotated: false,
        returnedEpoch: undefined,
      }
    }

    case "get": {
      const { key } = ev
      if (s.curr.includes(key)) {
        return {
          state: s,
          hitTier: "curr",
          measured: false,
          wroteCurr: false,
          rotated: false,
          returnedEpoch: s.residentEpoch,
        }
      }
      if (s.prev.includes(key)) {
        if (s.inPlacement) {
          // Placement reads a stable snapshot; stage promotion into `pending` without mutating `curr`/`prev`.
          const pending = s.pending.includes(key) ? s.pending : [...s.pending, key]
          return {
            state: { ...s, pending },
            hitTier: "prev",
            measured: false,
            wroteCurr: false,
            rotated: false,
            returnedEpoch: s.residentEpoch,
          }
        }
        const promoted = insertIntoTwoGen(s.curr, s.prev, key)
        return {
          state: { ...s, curr: promoted.curr, prev: promoted.prev, residentEpoch: s.fontEpoch },
          hitTier: "prev",
          measured: false,
          wroteCurr: true,
          rotated: promoted.rotated,
          returnedEpoch: s.residentEpoch,
        }
      }
      if (s.inPlacement && s.pending.includes(key)) {
        return {
          state: s,
          hitTier: "pending",
          measured: false,
          wroteCurr: false,
          rotated: false,
          returnedEpoch: s.fontEpoch,
        }
      }
      // Cache miss -> measure via Canvas2D
      if (s.inPlacement) {
        return {
          state: { ...s, pending: [...s.pending, key] },
          hitTier: "miss",
          measured: true,
          wroteCurr: false,
          rotated: false,
          returnedEpoch: s.fontEpoch,
        }
      }
      const inserted = insertIntoTwoGen(s.curr, s.prev, key)
      return {
        state: { ...s, curr: inserted.curr, prev: inserted.prev, residentEpoch: s.fontEpoch },
        hitTier: "miss",
        measured: true,
        wroteCurr: true,
        rotated: inserted.rotated,
        returnedEpoch: s.fontEpoch,
      }
    }
  }
}

function sameArr(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

const initial: TwoGenState = {
  curr: [],
  prev: [],
  pending: [],
  fontEpoch: 0,
  residentEpoch: 0,
  inPlacement: false,
}

function eventsFor(s: TwoGenState): readonly CacheEvent[] {
  const list: CacheEvent[] = [
    { kind: "get", key: 0 },
    { kind: "get", key: 1 },
    { kind: "get", key: 2 },
    { kind: "getLong" },
    { kind: "bumpFontEpoch" },
  ]
  if (s.inPlacement) {
    list.push({ kind: "commitPlacement" }, { kind: "abortPlacement" })
  } else {
    list.push({ kind: "beginPlacement" })
  }
  return list
}

test("WebTwoTierTextCache: exhaustive BFS verifies zero-write curr hit, prev promotion, bounded rotation, long-line bypass, fontEpoch invalidation, and deferred admission", () => {
  expect(LONG_KEY).toBeGreaterThan(SHORT_KEYS[SHORT_KEYS.length - 1])
  const report = modelCheck<TwoGenState, CacheEvent, TwoGenResult>({
    name: "WebTwoTierTextCache",
    initial,
    key: s => `${s.curr.join(",")}|${s.prev.join(",")}|${s.pending.join(",")}|${s.fontEpoch}|${s.residentEpoch}|${Number(s.inPlacement)}`,
    events: eventsFor,
    step: stepTwoGenCache,
    invariants: [
      {
        name: "WT-3-bounded-generation-capacity",
        check: s => s.curr.length <= CAP && s.prev.length <= CAP && (!s.inPlacement ? s.pending.length === 0 : true),
        fault: (s, ev, r) => ev.kind === "get" && !s.inPlacement && !s.curr.includes(ev.key) && s.curr.length === CAP
          ? { ...r, state: { ...r.state, curr: [...s.curr, ev.key] }, rotated: false }
          : undefined,
      },
      {
        name: "WT-5-resident-epoch-matches-font-epoch",
        check: s => (s.curr.length === 0 && s.prev.length === 0) || s.residentEpoch === s.fontEpoch,
        fault: (s, ev) => ev.kind === "bumpFontEpoch" && (s.curr.length > 0 || s.prev.length > 0)
          ? {
            // Fault: bump fontEpoch without clearing stale resident entries.
            state: { ...s, fontEpoch: s.fontEpoch === 0 ? 1 : 0 },
            hitTier: "none",
            measured: false,
            wroteCurr: false,
            rotated: false,
            returnedEpoch: undefined,
          }
          : undefined,
      },
    ],
    transitionInvariants: [
      {
        name: "WT-1-curr-zero-write-hit",
        check: (s, ev, r) => {
          if (ev.kind !== "get" || !s.curr.includes(ev.key)) return true
          return r.hitTier === "curr" && !r.measured && !r.wroteCurr && !r.rotated &&
            sameArr(r.state.curr, s.curr) && sameArr(r.state.prev, s.prev) &&
            r.returnedEpoch === s.fontEpoch
        },
        fault: (s, ev, r) => ev.kind === "get" && s.curr.includes(ev.key)
          ? { ...r, wroteCurr: true }
          : undefined,
      },
      {
        name: "WT-2-prev-promotion-preserves-stability",
        check: (s, ev, r) => {
          if (ev.kind !== "get" || s.curr.includes(ev.key) || !s.prev.includes(ev.key)) return true
          if (r.hitTier !== "prev" || r.measured || r.returnedEpoch !== s.fontEpoch) return false
          return s.inPlacement
            ? sameArr(r.state.curr, s.curr) && sameArr(r.state.prev, s.prev) && r.state.pending.includes(ev.key)
            : r.state.curr.includes(ev.key) && r.wroteCurr
        },
        fault: (s, ev, r) => ev.kind === "get" && !s.curr.includes(ev.key) && s.prev.includes(ev.key) && !s.inPlacement
          ? { ...r, state: { ...s }, wroteCurr: false }
          : undefined,
      },
      {
        name: "WT-3-rotation-preserves-prior-generation",
        check: (s, ev, r) => {
          if (ev.kind !== "get" || s.inPlacement || s.curr.includes(ev.key) || s.curr.length < CAP) return true
          return r.rotated && sameArr(r.state.prev, s.curr) && sameArr(r.state.curr, [ev.key])
        },
        fault: (s, ev, r) => ev.kind === "get" && !s.inPlacement && !s.curr.includes(ev.key) && s.curr.length === CAP
          ? { ...r, state: { ...r.state, prev: [] } }
          : undefined,
      },
      {
        name: "WT-4-long-line-bypass",
        check: (s, ev, r) => {
          if (ev.kind !== "getLong") return true
          return r.hitTier === "bypass" && r.measured && !r.wroteCurr && !r.rotated &&
            sameArr(r.state.curr, s.curr) && sameArr(r.state.prev, s.prev) && sameArr(r.state.pending, s.pending)
        },
        fault: (s, ev, r) => ev.kind === "getLong"
          ? { ...r, wroteCurr: true }
          : undefined,
      },
      {
        name: "WT-6-deferred-admission-and-abort-isolation",
        check: (s, ev, r) => {
          if (s.inPlacement && ev.kind === "get") {
            return sameArr(r.state.curr, s.curr) && sameArr(r.state.prev, s.prev) && !r.wroteCurr && !r.rotated
          }
          if (ev.kind === "abortPlacement") {
            return !r.state.inPlacement && r.state.pending.length === 0 &&
              sameArr(r.state.curr, s.curr) && sameArr(r.state.prev, s.prev)
          }
          if (ev.kind === "commitPlacement") {
            return !r.state.inPlacement && r.state.pending.length === 0 &&
              s.pending.every(k => r.state.curr.includes(k) || r.state.prev.includes(k))
          }
          return true
        },
        fault: (s, ev, r) => s.inPlacement && ev.kind === "get" && !s.curr.includes(ev.key) && !s.prev.includes(ev.key)
          ? {
            // Fault: write miss directly into `curr` during placement, risking self-eviction.
            ...r,
            state: { ...r.state, curr: insertIntoTwoGen(s.curr, s.prev, ev.key).curr },
            wroteCurr: true,
          }
          : undefined,
      },
    ],
  })

  expect(report.states).toBeGreaterThan(20)
  expect(report.controls.length).toBe(7)
  expect(report.controls.every(c => c.counterexample.length > 0)).toBe(true)
})

test("TwoGenLineCache live implementation matches formal state machine across zero-write hits, promotion, rotation, long-line bypass, fontEpoch, and deferred placement", () => {
  const cache = new TwoGenLineCache<number>({ maxEntriesPerGen: 2, maxLineLen: 8 })
  const bucket = "12px sans-serif|ltr"

  // Insert 2 entries into curr -> no rotation
  cache.set(bucket, "a", 10)
  cache.set(bucket, "b", 20)
  expect(cache.inspectBucket(bucket)).toEqual({ currSize: 2, prevSize: 0, pendingSize: 0 })

  // Hot hit in curr -> zero write, no rotation
  expect(cache.get(bucket, "a")).toBe(10)
  expect(cache.inspectBucket(bucket)).toEqual({ currSize: 2, prevSize: 0, pendingSize: 0 })

  // 3rd key triggers smooth rotation: prev = {a, b}, curr = {c}
  cache.set(bucket, "c", 30)
  expect(cache.inspectBucket(bucket)).toEqual({ currSize: 1, prevSize: 2, pendingSize: 0 })

  // Next-hot hit in prev promotes "a" into curr
  expect(cache.get(bucket, "a")).toBe(10)
  expect(cache.inspectBucket(bucket)).toEqual({ currSize: 2, prevSize: 1, pendingSize: 0 })

  // Long line bypasses completely without triggering rotation
  cache.set(bucket, "123456789", 999)
  expect(cache.get(bucket, "123456789")).toBeUndefined()
  expect(cache.inspectBucket(bucket)).toEqual({ currSize: 2, prevSize: 1, pendingSize: 0 })

  // Deferred placement admission: prev ("b") and curr ("c", "a") stay stable during placement,
  // even when staging more new keys than maxEntriesPerGen!
  cache.beginPlacement()
  cache.set(bucket, "d", 40)
  cache.set(bucket, "e", 50)
  cache.set(bucket, "f", 60)
  // "b" (in prev) and "a" (in curr) must still be readable without self-eviction!
  expect(cache.get(bucket, "b")).toBe(20)
  expect(cache.get(bucket, "a")).toBe(10)
  expect(cache.get(bucket, "d")).toBe(40)
  expect(cache.inspectBucket(bucket)).toEqual({ currSize: 2, prevSize: 1, pendingSize: 4 })

  // Abort discards pending without touching curr/prev
  cache.abortPlacement()
  expect(cache.get(bucket, "d")).toBeUndefined()
  expect(cache.inspectBucket(bucket)).toEqual({ currSize: 2, prevSize: 1, pendingSize: 0 })

  // Commit atomically admits staged entries
  cache.beginPlacement()
  cache.set(bucket, "g", 70)
  cache.commitPlacement()
  expect(cache.get(bucket, "g")).toBe(70)
  expect(cache.inPlacement).toBe(false)

  // Atomic fontEpoch invalidation clears everything
  const epochBefore = cache.epoch
  cache.invalidate()
  expect(cache.epoch).toBe(epochBefore + 1)
  expect(cache.get(bucket, "g")).toBeUndefined()
  expect(cache.inspectBucket(bucket)).toEqual({ currSize: 0, prevSize: 0, pendingSize: 0 })
})
