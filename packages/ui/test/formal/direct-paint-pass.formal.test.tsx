/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import { Col, Paragraph, Rect, ScrollView, Show, Text, createSignal, fallbackTheme, rawColor, signal } from "../../src"
import { DirectPaintPass, PaintWork, SharedCutoverState } from "../../src/runtime/shared-cutover-state"
import {
  CMD_APPEND_CHILD, CMD_MARK_DIRTY, CMD_SET_ISLAND_METRICS, CMD_SET_NODE_GLYPHS, CMD_SET_NODE_PRESENTATION,
  CommandRingWriter, PRES_FLAG_HIT_POINTER,
} from "../../src/runtime/shared-scene-bridge"
import { SOA_DIRTY_LAYOUT, SOA_DIRTY_PAINT } from "../../src/runtime/soa-store"
import type { HostNode } from "../../src/runtime/tree-nodes"
import { mountScene } from "../harness"
import { modelCheck } from "./model-checker"

test("exhaustive BFS over paint work joins once per channel, handle generation and reconciliation", () => {
  type State = readonly [number, number]
  type Event = { kind: "append" | "recycle" | "begin"; mask: number; slot: number }
  type Result = { state: State; emitted: number }
  const events: Event[] = []
  for (const kind of ["append", "recycle", "begin"] as const) {
    for (const slot of [0, 1]) for (let mask = 0; mask < 8; mask++) events.push({ kind, mask, slot })
  }
  const stats = modelCheck<State, Event, Result>({
    name: "DirectPaintPass",
    initial: [0, 0],
    events: () => events,
    step(from, e) {
      const pass = new DirectPaintPass()
      const handles = [0x101, 0x201]
      pass.begin()
      for (const i of [0, 1]) pass.claim(handles[i], from[i])
      if (e.kind === "begin") pass.begin()
      if (e.kind === "recycle") handles[e.slot]++
      const emitted = pass.claim(handles[e.slot], e.mask)
      const read = (i: number) => PaintWork.All ^ pass.claim(handles[i], PaintWork.All)
      return { emitted, state: [read(0), read(1)] }
    },
    transitionInvariants: [{
      name: "each requested channel executes exactly on its first request",
      check(from, e, out) {
        return [1, 2, 4].every(bit => Boolean(out.emitted & bit) ===
          (Boolean(e.mask & bit) && (e.kind !== "append" || !(from[e.slot] & bit))))
      },
      fault(from, e, out) {
        if (e.kind === "append" && e.mask === from[e.slot] && e.mask) return { ...out, emitted: e.mask }
      },
    }, {
      name: "coverage survives only on the same live handle in the same pass",
      check(from, e, out) {
        return [0, 1].every(i => [1, 2, 4].every(bit => {
          const retained = e.kind !== "begin" && (e.kind !== "recycle" || i !== e.slot) && Boolean(from[i] & bit)
          return Boolean(out.state[i] & bit) === (retained || (i === e.slot && Boolean(e.mask & bit)))
        }))
      },
      fault(from, e, out) {
        if (e.kind === "recycle" && !e.mask && from[e.slot]) return { ...out, state: from }
      },
    }],
  })
  expect([stats.states, stats.transitions, stats.controls.length]).toEqual([64, 3072, 2])
})

test("a shared color field fans out only to its current owners and releases the last listener", () => {
  const cut = new SharedCutoverState()
  cut.main.fullSyncNeeded = false
  cut.main.paintSynced = true
  const colors = cut.paintSubscriptions
  const nodes = [{}, {}, {}] as HostNode[]
  const a = signal(fallbackTheme)
  const b = signal(fallbackTheme)
  let wakes = 0
  cut.directWake = () => { wakes++ }
  const red = rawColor("#ff0000")
  const blue = rawColor("#0000ff")
  const read = (i: number) => colors.textColor(257 + 256 * i, nodes[i], i === 2 ? b : a, "text")
  for (const i of [0, 1, 2]) expect(read(i)).toBe(rawColor(fallbackTheme.colors.text!))
  a.set({ ...fallbackTheme, colors: { ...fallbackTheme.colors, text: red } })
  expect(wakes).toBe(1)
  expect([...cut.main.dirtyPaintNodes]).toEqual(nodes.slice(0, 2))
  expect(read(1)).toBe(red)
  expect(read(2)).toBe(rawColor(fallbackTheme.colors.text!))
  cut.main.dirtyPaintNodes.clear()
  const local = signal(blue)
  expect(colors.textColor(257, nodes[0], a, local)).toBe(blue)
  colors.release(513, nodes[1])
  a.set(fallbackTheme)
  expect(wakes).toBe(1)
  local.set(red)
  expect([...cut.main.dirtyPaintNodes]).toEqual([nodes[0]])
  expect(colors.textColor(257, nodes[0], a, blue)).toBe(blue)
  local.set(blue)
  colors.clear()
  b.set({ ...fallbackTheme, colors: { ...fallbackTheme.colors, text: red } })
  expect(wakes).toBe(2)
})

function commits(scene: ReturnType<typeof mountScene>) {
  const backend = scene.tree.sharedBackend!
  const commit = backend.commitCommands!.bind(backend)
  const commands: { op: number; handle: number; value: number }[] = []
  function capture(words: Uint32Array, length: number) {
    for (let i = 0; i < length;) {
      const fixed = (words[i] >>> 8) & 255
      const payload = i + (fixed ? 1 : 2)
      commands.push({ op: words[i] & 255, handle: words[payload], value: words[payload + 1] })
      i += fixed || words[i + 1]
    }
  }
  const tick = backend.commitAndTick!.bind(backend)
  backend.commitAndTick = (words, length, ...args) => {
    capture(words, length)
    return tick(words, length, ...args)
  }
  backend.commitCommands = (words, length) => {
    capture(words, length)
    return commit(words, length)
  }
  return commands
}

test("coalesced text edits publish one intrinsic witness and one glyph stream per live host", () => {
  const [word, set] = createSignal("111")
  const scene = mountScene(() => <Col>
    <Text width={120} text={word()} />
    <Paragraph width={120} align="center" selectable={false} runs={[{ text: word() }]} />
  </Col>)
  try {
    scene.tick()
    const log = commits(scene)
    for (const value of ["222", "333", "444", "555"]) {
      log.length = 0
      set("000")
      set(value)
      expect(scene.tick(0)?.layoutPasses).toBe(1)
      for (const op of [CMD_SET_ISLAND_METRICS, CMD_SET_NODE_GLYPHS]) {
        const records = log.filter(c => c.op === op)
        expect(records).toHaveLength(2)
        expect(new Set(records.map(c => c.handle)).size).toBe(2)
      }
      expect(log.some(c => c.op === CMD_MARK_DIRTY && (c.value & (SOA_DIRTY_LAYOUT | SOA_DIRTY_PAINT)))).toBe(false)
    }
  } finally { scene.dispose() }
})

test("changing sticky insets never republishes an unchanged scroll ancestor", () => {
  const [inset, set] = createSignal(0)
  const scene = mountScene(() => <ScrollView width={160} height={80} offset={24}>
    <Rect sticky="top" stickyOffset={inset()} height={20} width={120} style={{ fill: rawColor("#ff0000") }} />
    <Rect width={120} height={240} />
  </ScrollView>)
  try {
    scene.tick()
    const log = commits(scene)
    for (const value of [1, 2, 0, 7]) {
      log.length = 0
      set(value)
      scene.tick()
      expect(log.filter(c => c.op === CMD_SET_NODE_PRESENTATION)).toHaveLength(1)
      expect(log.some(c => c.op === CMD_MARK_DIRTY && c.value & SOA_DIRTY_PAINT)).toBe(false)
    }
  } finally { scene.dispose() }
})

test.each(["start", "center"] as const)("a run changing both text and link eligibility publishes the new hit mask (align=%s)", align => {
  const [linked, set] = createSignal(false)
  const scene = mountScene(() => <Paragraph width={150} align={align} selectable={false}
    runs={linked() ? [{ text: "linked", href: "https://example.org" }] : [{ text: "static" }]} />)
  try {
    scene.tick()
    const log = commits(scene)
    for (const value of [true, false, true, false]) {
      log.length = 0
      set(value)
      scene.tick()
      const records = log.filter(c => c.op === CMD_SET_NODE_PRESENTATION)
      expect(records).toHaveLength(1)
      expect(Boolean(records[0].value & PRES_FLAG_HIT_POINTER)).toBe(value)
    }
  } finally { scene.dispose() }
})

test("glyph commands snapshot current words even when the producer reuses or slices its backing store", () => {
  const cmd = new CommandRingWriter(64)
  const words = new Uint32Array(48)
  const emit = (src: Uint32Array) => cmd.setNodeGlyphs(257, 1, [undefined], [1], 1, src, 0, 0, 1, 1)
  for (let i = 0; i < 32; i++) {
    const start = i % 3 === 2 ? 12 : 0
    words.fill(i + 1, start, start + 12)
    emit(words.subarray(start))
  }
  for (let i = 0; i < 32; i++) expect(cmd.words[i * 23 + 11]).toBe(i + 1)
  const length = cmd.length
  expect(() => emit(words.subarray(0, 4))).toThrow(RangeError)
  expect(cmd.length).toBe(length)
})

test("allocation covers the initial layout write and recycling creates fresh glyph owners", () => {
  const [mounted, set] = createSignal(false)
  const scene = mountScene(() => <Col><Show when={mounted()}>
    <Col>{[1, 2, 3].map(i => <Text text={String(i)} />)}</Col>
  </Show></Col>)
  try {
    scene.tick()
    const log = commits(scene)
    for (let i = 0; i < 8; i++) {
      log.length = 0
      set(true)
      scene.tick()
      const mountedHandles = new Set(log.filter(c => c.op === CMD_APPEND_CHILD).map(c => c.value))
      expect(mountedHandles.size).toBe(4)
      expect(log.some(c => c.op === CMD_MARK_DIRTY && mountedHandles.has(c.handle) && c.value & SOA_DIRTY_LAYOUT)).toBe(false)
      expect(log.filter(c => c.op === CMD_SET_NODE_GLYPHS)).toHaveLength(3)
      set(false)
      scene.tick()
      expect(scene.tree.sharedCutover!.directTextGlyphs.size).toBe(0)
    }
  } finally { scene.dispose() }
})
