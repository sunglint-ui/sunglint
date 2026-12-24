import { expect, test } from "bun:test"
import { DirectDrawTableSet, DRAW_HEADER_WORDS, DRAW_TABLE_INSTANCES } from "../../src/runtime/shared-scene-bridge"
import { modelCheck } from "./model-checker"

// Four one-bit instance payloads. Prior and next contents are independent of
// the packet's interval representation. XOR is the exact set of changes.
type Result = { state: number; writes: number; retry: number; full: number; combined: number }
const patterns = Array.from({ length: 16 }, (_, i) => i)
const bits = (mask: number) => [0, 1, 2, 3].filter(i => mask & (1 << i))

function step(previous: number, next: number): Result {
  const set = new DirectDrawTableSet()
  const table = set.instances
  const payload = new Uint32Array(4 * table.wordsPerRecord)
  const stage = (before: number, after: number) => {
    const dirty = bits(before ^ after)
    const summary = set.summaryU32
    summary.fill(0)
    summary[0] = 4
    summary[26] = 4
    summary[9] = dirty[0] ?? 0
    summary[10] = dirty.length ? dirty.at(-1)! + 1 : 0
    for (let i = 1; i < dirty.length; i++) {
      if (dirty[i] === dirty[i - 1] + 1) continue
      const at = (DRAW_HEADER_WORDS + 5) + 2 * summary[DRAW_HEADER_WORDS + DRAW_TABLE_INSTANCES]++
      summary.set([dirty[i - 1] + 1, dirty[i]], at)
    }
    for (let i = 0; i < 4; i++) payload[i * 12] = (after >> i) & 1
    set.applySummary(summary, (_, t, __, count, start, end) => t.setRange(count, start, end))
  }
  let gpu = previous
  const upload = (_: ArrayBuffer, offset: number, length: number) => {
    for (let i = offset / 48; i < (offset + length) / 48; i++) {
      gpu = (gpu & ~(1 << i)) | (payload[i * 12] << i)
    }
  }
  table.setBuffer(payload.buffer, 1)
  stage(0, previous)
  table.flush(upload)
  stage(previous, next)
  const writes = table.flush(upload)
  const state = gpu

  stage(next, previous)
  if (previous !== next) expect(() => table.flush(() => { throw new Error("interrupted") })).toThrow("interrupted")
  const retry = table.flush(upload)
  stage(previous, next)
  stage(next, next ^ 10)
  table.flush(upload)
  const combined = gpu
  table.setBuffer(payload.buffer, 2)
  const full = table.flush(upload)
  return { state, writes, retry, full, combined }
}

test("exhaustive BFS checks sparse draw packets, retry, coalescing and generation changes", () => {
  const report = modelCheck<number, number, Result>({
    name: "DrawSpans", initial: 0, events: () => patterns, step,
    transitionInvariants: [{
      name: "every changed record reaches the device",
      check: (_, next, r) => r.state === next,
      fault: (p, next, r) => p !== next ? { ...r, state: p } : undefined,
    }, {
      name: "no clean gap is transferred in an ordered packet within budget",
      check: (p, next, r) => r.writes === bits(p ^ next).length,
      fault: (p, next, r) => (p ^ next) === 9 ? { ...r, writes: 4 } : undefined,
    }, {
      name: "failed writes preserve pending spans",
      check: (_, __, r) => r.retry === r.writes,
      fault: (_, __, r) => r.writes ? { ...r, retry: 0 } : undefined,
    }, {
      name: "unacknowledged edits survive a later packet",
      check: (_, next, r) => r.combined === (next ^ 10),
      fault: (_, next, r) => ({ ...r, combined: next }),
    }, {
      name: "new backing generations require the entire active prefix",
      check: (_, __, r) => r.full === 4,
      fault: (_, __, r) => ({ ...r, full: 0 }),
    }],
  })
  expect([report.states, report.transitions, report.controls.length]).toEqual([16, 256, 5])
})
