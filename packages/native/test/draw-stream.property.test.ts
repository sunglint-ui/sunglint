import { expect, test } from "bun:test"
import { Composition, publishBatches, type Batch } from "@sunglint/ui/host"
import { random } from "../../ui/test/harness"
import { NativeDrawStream } from "../src/gpu/draw-stream"

const viewport = { width: 120, height: 80, pixelWidth: 240, pixelHeight: 160 }
const box = { x: 16, y: 12, width: 24, height: 32 }

test.each([25, 500, 4000])("one live pass among %i draws never rescans or copies the stable draws", size => {
  let reads = 0
  const stream = new NativeDrawStream()
  const batches: Batch[] = Array.from({ length: size }, (_, start) => ({
    start, count: 1, get texture() { reads++; return start % 2 + 1 },
  }))
  const backdrop = { sigma: 3, measure: () => box }
  batches.splice(size >> 1, 0, { start: size, count: 1, shader: 7, backdrop })
  publishBatches(batches)
  const draw = () => {
    const packet = stream.prepare(batches, viewport)
    packet.commit()
    return packet.draws
  }
  const first = draw().slice()
  expect(first.length).toBe(8 * (size + 2))
  reads = 0
  expect(draw()).toEqual(first)
  expect(stream.encodedWords).toBe(0)
  expect(stream.copiedWords).toBe(0)
  backdrop.sigma = 1
  stream.invalidateCaptures()
  expect(draw()).not.toEqual(first)
  expect(stream.encodedWords).toBe(8)
  expect(stream.copiedWords).toBe(0)
  expect(reads).toBe(0)
  publishBatches(batches)
  draw()
  expect(reads).toBeGreaterThanOrEqual(size)
})

test("aligned clips, overlapping moves and growing prefixes preserve unaffected suffixes", () => {
  const stream = new NativeDrawStream()
  const clips = [0, 1, 2].map(() => ({ bounds: { ...box } }))
  const batches = publishBatches([
    { start: 0, count: 1, custom: { passKind: 1, resourceId: 2, measure: () => clips[0].bounds } },
    ...Array.from({ length: 60 }, (_, start) => ({ start, count: 1, texture: start % 2 + 1, clip: clips[start < 3 ? 1 : 2] })),
  ])
  const draw = () => {
    const packet = stream.prepare(batches, viewport)
    expect(packet.draws).toEqual(new NativeDrawStream().prepare([...batches], viewport).draws)
    packet.commit()
  }
  draw()
  clips[1].bounds.x += 1
  draw()
  expect(stream.encodedWords).toBe(3 * 8)
  expect(stream.copiedWords).toBe(0)
  for (const width of [0, 8, 0, 32]) {
    clips[0].bounds.width = width
    draw()
    expect(stream.encodedWords).toBe(width ? 16 : 0)
    expect(stream.copiedWords).toBe(60 * 8)
  }
})

test("a mutable viewport and a delayed commit cannot resurrect overwritten words", () => {
  const stream = new NativeDrawStream()
  const view = { ...viewport, originX: 0 }
  const a = publishBatches([{ start: 3, count: 1, clip: { bounds: box } }])
  const b = publishBatches([{ start: 7, count: 1 }])
  stream.prepare(a, view).commit()
  view.originX = 2
  const moved = stream.prepare(a, view)
  expect(moved.draws[4]).toBe(28)
  stream.prepare(b, view)
  moved.commit()
  expect(stream.prepare(a, view).draws[0]).toBe(3)
  const pending = stream.prepare(a, view)
  stream.invalidate()
  pending.commit()
  stream.prepare(a, view)
  expect(stream.encodedWords).toBe(8)
})

test("segmented packets match regrouping and full encoding across edits, scope moves and rejection", () => {
  for (let seed = 1; seed <= 16; seed++) {
    const next = random(seed)
    const pick = (n: number) => Math.floor(next() * n)
    const stream = new NativeDrawStream()
    const reference = new NativeDrawStream()
    const view = { ...viewport, originX: 0, originY: 0 }
    const clips = Array.from({ length: 4 }, () => ({ bounds: { ...box } }))
    const scopes = Array.from({ length: 4 }, () => new Composition(() => box))
    const effectBox = { ...box }
    const backdrop = { sigma: 2, maxDisplacement: 3, needsBlur: true, sampleThroughOpacity: true, measure: () => effectBox }
    const custom = { passKind: 3, resourceId: 5, hasCompute: false, measure: () => effectBox }
    const make = (i: number): Batch => ({
      start: i, count: Number(pick(10) > 0), texture: [undefined, 1, 2][pick(3)],
      clip: clips[pick(6)], composition: scopes[pick(8)],
      backdrop: i % 9 === 3 ? backdrop : undefined, custom: i % 9 === 7 ? custom : undefined,
    })
    const batches = Array.from({ length: 36 }, (_, i) => make(i))
    publishBatches(batches)
    for (let step = 0; step < 160; step++) {
      const index = pick(scopes.length), scope = scopes[index], clip = clips[pick(clips.length)]
      const i = pick(batches.length)
      switch (pick(16)) {
        case 0: scope.parent = scopes[pick(index + 1) - 1]; break
        case 1: scope.opacity = [0, 0.5, 0.75, 1][pick(4)]; break
        case 2: scope.configure(scope.parent, scope.opacity, {
          rotateX: [0, Math.PI, -0.6][pick(3)], rotateY: pick(2), perspective: pick(300),
          pivotX: next(), pivotY: next(), backfaceHidden: !!pick(2),
        }); break
        case 3: clip.bounds.x = pick(160) - 40; clip.bounds.width = pick(4) * 8; break
        case 4: clip.bounds = { ...box, y: pick(60) - 20 }; break
        case 5: view.pixelWidth = pick(2) ? 240 : 180; view.originY = pick(24) - 12; break
        case 6: view.originX = pick(40) - 20; view.width = 100 + pick(40); break
        case 7: backdrop.sigma = [0, 1, 2, 8][pick(4)]; backdrop.needsBlur = !!pick(2); break
        case 8: backdrop.maxDisplacement = 48 * next(); backdrop.sampleThroughOpacity = !!pick(2); break
        case 9: effectBox.width = pick(4) * 10; effectBox.x = pick(64) - 16; break
        case 10: custom.resourceId = pick(24); custom.hasCompute = !!pick(2); break
        case 11: batches.splice(i, 0, make(step)); publishBatches(batches); break
        case 12: if (batches.length > 2) batches.splice(i, 1); publishBatches(batches); break
        case 13: batches.reverse(); publishBatches(batches); break
        case 14: batches[i].texture = pick(3); batches[i].count = pick(2); publishBatches(batches); break
        case 15: stream.invalidate(); reference.invalidate(); break
      }
      const blend = !!pick(2)
      // Keep the same committed capture history, but give the oracle a new, unpublished order.
      const actual = stream.prepare(batches, view, blend)
      const expected = reference.prepare([...batches], { ...view }, blend)
      const { commit: commitActual, ...a } = actual
      const { commit: commitExpected, ...b } = expected
      expect(a, `seed ${seed}, step ${step}`).toEqual(b)
      if (pick(5)) { commitActual(); commitExpected() }
    }
  }
})

test("a change to one pure clip rewrites only the draws with changed pixel scissors", () => {
  const stream = new NativeDrawStream()
  const clips = Array.from({ length: 100 }, () => ({ bounds: { ...box } }))
  const batches = publishBatches(clips.map((clip, start) => ({ start, count: 1, clip })))
  stream.prepare(batches, viewport).commit()
  clips[73].bounds.width -= 0.1
  stream.prepare(batches, viewport).commit()
  expect(stream.encodedWords).toBe(0)
  clips[73].bounds.x += 1
  const changed = stream.prepare(batches, viewport)
  expect(stream.encodedWords).toBe(8)
  expect(changed.draws).toEqual(new NativeDrawStream().prepare([...batches], viewport).draws)
})
