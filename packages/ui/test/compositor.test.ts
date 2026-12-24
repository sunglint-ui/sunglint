import { expect, test } from "bun:test"
import { Composition, Compositor, invalidateComposition, isBackdrop, isComposite, passScissor, publishBatches, publishedBatchClips, samplesContentBackdrop } from "../src/render/compositor"
import type { Batch } from "../src/render/presenter"
import { PaintUniforms } from "../src/render/paint-uniforms"
import { ViewTransition } from "../src/runtime/transition"
import { defineShaderPaint } from "../src/render/shader-paint"
import { signal } from "../src/runtime/reactive"
import { random } from "./harness"

test("opacity tracks validate fractions and clamp spring overshoot", () => {
  expect(() => new ViewTransition({ enter: { opacity: -0.1 } }, true)).toThrow()
  expect(() => new ViewTransition({ exit: { opacity: 1.1 } }, true)).toThrow()
  const transition = new ViewTransition({ enter: { opacity: 0 }, animation: { durationMs: 100, easing: "linear" } }, true)
  expect(transition.opacity).toBe(0)
  transition.advance(0)
  transition.advance(50)
  expect(transition.opacity).toBe(0.5)
  transition.target(true)
  transition.advance(50)
  transition.advance(100)
  expect(transition.opacity).toBe(0.25)
  transition.tracks.opacity.value = 1.2
  expect(transition.opacity).toBe(1)
})

test("nested subtree captures reuse contents, invalidate ancestors and retry failed frames", () => {
  const compositor = new Compositor()
  const viewport = { width: 32, height: 32, pixelWidth: 32, pixelHeight: 32 }
  const outer = new Composition()
  const inner = new Composition()
  outer.configure(undefined, 0.5)
  inner.configure(outer, 0.5)
  const batches: Batch[] = [
    { start: 0, count: 1 },
    { start: 1, count: 1, composition: outer },
    { start: 2, count: 1, composition: inner },
    { start: 3, count: 1, composition: outer },
    { start: 4, count: 1 },
  ]
  const first = compositor.plan(batches, viewport)
  const group = first.commands[1]
  if (!isComposite(group)) throw new Error("Expected a composite")
  expect(group.capture).toBe(true)
  expect(group.children.map(command => isComposite(command) ? command.scope : command.start)).toEqual([1, inner, 3])
  expect(compositor.plan(batches, viewport).commands[1]).toMatchObject({ capture: true })
  first.commit()
  outer.configure(undefined, 0.75)
  const second = compositor.plan(batches, viewport)
  expect(second.commands[1]).toMatchObject({ capture: false, children: [] })
  second.commit()
  inner.configure(outer, 0.25)
  const third = compositor.plan(batches, viewport)
  expect(third.commands[1]).toMatchObject({ capture: true })
  // The child's surface was pruned when its parent was reused, so it is recaptured safely.
  expect(isComposite(third.commands[1]) && third.commands[1].children[1]).toMatchObject({ capture: true })
  third.commit()
  invalidateComposition(inner)
  expect(compositor.plan(batches, viewport).commands[1]).toMatchObject({ capture: true })
  expect(compositor.plan(batches, { width: 64, height: 64, pixelWidth: 64, pixelHeight: 64 }).commands[1]).toMatchObject({ capture: true })
  outer.configure(undefined, 1)
  expect(compositor.plan(batches, viewport).commands.map(command => isComposite(command) ? "composite" : command.count)).toEqual([2, "composite", 2])
  inner.configure(outer, 1)
  expect(compositor.plan(batches, viewport).commands).toMatchObject([{ start: 0, count: 5 }])
  outer.configure(undefined, 0)
  expect(compositor.plan(batches, viewport).commands.map(command => (command as Batch).start)).toEqual([0, 4])
})

test("uniform changes invalidate only the scopes that reference that paint, and release their subscriptions", () => {
  const uniforms = new PaintUniforms(() => {})
  const scope = new Composition()
  const value = signal(0)
  const shader = defineShaderPaint({ name: "cache", wgsl: "", uniformWords: 1, usesTime: false,
    fields: [{ name: "value", kind: "f32", offset: 0 }] })
  const entry = uniforms.retain(shader.bind({ value }))
  entry.compositions.set(scope, 1)
  uniforms.update(0)
  const before = scope.revision
  value.set(0.5)
  uniforms.update(16)
  expect(scope.revision).toBeGreaterThan(before)
  const after = scope.revision
  uniforms.update(32)
  expect(scope.revision).toBe(after)
  entry.compositions.delete(scope)
  uniforms.release(entry)
  const removed = scope.revision
  value.set(1)
  uniforms.update(48)
  expect(scope.revision).toBe(removed)
})

test("composition extents follow visible world bounds and invalidate a moved capture", () => {
  const compositor = new Compositor()
  const viewport = { width: 256, height: 256, pixelWidth: 256, pixelHeight: 256 }
  let box = { x: 34, y: 50, width: 8, height: 8 }
  const scope = new Composition(() => box)
  scope.configure(undefined, 0.5)
  const batches = [{ start: 0, count: 1, composition: scope }]
  const first = compositor.plan(batches, viewport)
  expect(first.commands[0]).toMatchObject({ capture: true, bounds: { x: 32, y: 48, width: 16, height: 16 } })
  expect(first.textureBytes).toBe(16 * 16 * 4)
  first.commit()
  scope.configure(undefined, 0.75)
  expect(compositor.plan(batches, viewport).commands[0]).toMatchObject({ capture: false })
  box = { ...box, x: 66 }
  expect(compositor.plan(batches, viewport).commands[0]).toMatchObject({ capture: true, bounds: { x: 64 } })
  box = { ...box, x: -4, y: -4 }
  expect(compositor.plan(batches, viewport).commands[0]).toMatchObject({ bounds: { x: 0, y: 0, width: 16, height: 16 } })
  box = { ...box, x: 300 }
  expect(compositor.plan(batches, viewport).commands).toHaveLength(0)
  expect(compositor.plan(batches, viewport).textureBytes).toBe(0)
  expect(passScissor({ x: 0, y: 0, width: 40, height: 60 }, { x: 32, y: 48, width: 16, height: 16 }))
    .toEqual({ x: 0, y: 0, width: 8, height: 12 })
})

const viewport = { width: 64, height: 64, pixelWidth: 64, pixelHeight: 64 }
const box = { x: 4, y: 8, width: 12, height: 16 }

test("a child's opacity belongs to its enclosing capture, including direct host writes", () => {
  const parent = new Composition(() => box), child = new Composition(() => box)
  parent.opacity = 0.75
  child.configure(parent, 0.5)
  const batches = publishBatches([{ start: 0, count: 1, composition: child }])
  const compositor = new Compositor()
  compositor.plan(batches, viewport).commit()
  const content = child.revision
  parent.opacity = 0.5
  expect(compositor.plan(batches, viewport).commands).toMatchObject([{ capture: false }])
  child.opacity = 0.25
  expect(child.revision).toBe(content)
  expect(compositor.plan(batches, viewport).commands).toMatchObject([{ capture: true, children: [{ capture: false }] }])
})

test("a cached or hidden ancestor skips the published batches on both surfaces", () => {
  const outer = new Composition(() => box)
  outer.configure(undefined, 0.5)
  const makeBatches = (count: number) => publishBatches(Array.from({ length: count }, (_, i): Batch => {
    const child = new Composition()
    child.configure(outer, 1)
    return { start: i, count: 1, composition: child }
  }))
  const flatBatches = makeBatches(256)
  const contentBatches = makeBatches(128)
  const overlayBatches = makeBatches(128)
  for (const batches of [flatBatches, contentBatches, overlayBatches]) {
    let lookups = 0
    const count = batches.length
    for (const batch of batches) {
      const scope = batch.composition
      const backdrop = batch.backdrop
      Object.defineProperties(batch, {
        composition: { configurable: true, get() { lookups++; return scope } },
        backdrop: { configurable: true, get() { lookups++; return backdrop } },
      })
    }
    const compositor = new Compositor()
    outer.configure(undefined, 0.5)
    expect(samplesContentBackdrop(batches)).toBe(false)
    const first = compositor.plan(batches, viewport)
    expect(first.commands).toMatchObject([{ capture: true, children: [{ start: batches[0].start, count }] }])
    first.commit()
    lookups = 0
    outer.configure(undefined, 0.25)
    expect(compositor.plan(batches, viewport).commands).toMatchObject([{ capture: false }])
    outer.configure(undefined, 0)
    const hidden = compositor.plan(batches, viewport)
    expect(hidden.commands).toHaveLength(0)
    hidden.commit()
    expect(samplesContentBackdrop(batches)).toBe(false)
    expect(lookups).toBe(0)
    outer.configure(undefined, 0.5)
    expect(compositor.plan(batches, viewport).commands).toMatchObject([{ capture: true }])
  }
})

test("clip dependencies belong to one publication and retain independent clips with equal bounds", () => {
  const a = { bounds: { ...box } }, b = { bounds: { ...box } }
  for (const batches of [[], [{ start: 0, count: 1 }], [a, b, a].map((clip, start) => ({ start, count: 1, clip }))]) {
    expect(publishedBatchClips(batches)).toBeUndefined()
    const clips = publishedBatchClips(publishBatches(batches))
    expect(clips).toHaveLength(batches.length === 3 ? 2 : 0)
    if (batches.length === 3) {
      expect(clips![0]).toBe(a)
      expect(clips![1]).toBe(b)
    }
    expect(publishedBatchClips(batches)).toBe(clips)
    expect(publishedBatchClips(publishBatches(batches))).not.toBe(clips)
  }
  const scope = new Composition()
  scope.opacity = 0
  const custom = { passKind: 1, resourceId: 4, measure: () => box }
  const backdrop = { sigma: 0, measure: () => box }
  const cases: [Partial<Batch>, boolean, boolean][] = [
    [{}, true, true], [{ composition: scope }, false, false], [{ backdrop }, false, true], [{ custom }, false, true],
  ]
  for (const [extra, reusable, partial] of cases) {
    const batches = publishBatches([{ start: 0, count: 1, ...extra }])
    expect(publishedBatchClips(batches) !== undefined).toBe(reusable)
    expect(new Compositor().plan(batches, viewport).allowsPartialRedraw).toBe(partial)
  }
})

test("a host can edit and reorder its own batch array between submissions", () => {
  const compositor = new Compositor()
  const scope = new Composition(() => box)
  scope.configure(undefined, 0.5)
  const a: Batch = { start: 0, count: 1 }, b: Batch = { start: 1, count: 1 }
  const batches = [a, b]
  expect(compositor.plan(batches, viewport).commands).toMatchObject([{ start: 0, count: 2 }])
  a.composition = scope
  b.backdrop = { sigma: 1, measure: () => box }
  batches.reverse()
  expect(samplesContentBackdrop(batches)).toBe(true)
  const frame = compositor.plan(batches, viewport)
  expect(frame.commands).toMatchObject([{ kind: "backdrop", batch: b }, { kind: "composite", scope, capture: true }])
  frame.commit()
  b.backdrop = undefined
  batches.pop()
  expect(samplesContentBackdrop(batches)).toBe(false)
  const last = compositor.plan(batches, viewport)
  expect(last.commands).toEqual([b])
  expect(last.retained.size).toBe(0)
})

test("a backdrop crosses empty translucent groups only up to the nearest painted surface", () => {
  const outer = new Composition(() => box), inner = new Composition(() => box)
  for (const painted of [undefined, outer, inner]) {
    const batches = publishBatches([
      { start: 0, count: 1, composition: painted },
      { start: 1, count: 1, composition: inner, backdrop: { sigma: 4, sampleThroughOpacity: true, measure: () => box } },
    ])
    for (const alpha of [0.25, 0.75, 0.5]) {
      outer.configure(undefined, 0.5)
      inner.configure(outer, alpha)
      const result = new Compositor().plan(batches, viewport)
      expect(samplesContentBackdrop(batches)).toBe(!painted)
      const pass = result.commands.find(isComposite)
      expect(pass?.scope).toBe(painted ? outer : undefined)
      const target = painted === inner ? pass!.children.find(isComposite)! : pass
      expect(target?.scope).toBe(painted)
      const filter = (target?.children ?? result.commands).find(isBackdrop)
      expect(filter?.opacity).toBe(painted === inner ? 1 : painted ? alpha : 0.5 * alpha)
    }
  }
})

test("adding opaque scopes preserves flat draw order and batch merging", () => {
  const next = random(0x5c0fe)
  const clips = [undefined, { bounds: box }]
  const ranges = (batches: Batch[]) => new Compositor().plan(publishBatches(batches), viewport).commands.map(command => {
    if ("kind" in command) throw new Error("Opaque draws must reach the current surface")
    return [command.start, command.count, command.texture, command.shader, command.clip]
  })
  for (let trial = 0; trial < 64; trial++) {
    const batches: Batch[] = []
    const add = (scope?: Composition) => batches.push({
      start: batches.length, count: 1, composition: scope, texture: [undefined, 1, 2][Math.floor(next() * 3)],
      shader: next() < 0.2 ? 1 : undefined, clip: clips[Number(next() < 0.2)],
    })
    const branch = (depth: number, parent?: Composition) => {
      const scope = new Composition()
      scope.configure(parent, 1)
      add(scope)
      if (depth) { branch(depth - 1, scope); branch(depth - 1, scope) }
      add(scope)
    }
    add()
    branch(3)
    add()
    expect(ranges(batches)).toEqual(ranges(batches.map(batch => ({ ...batch, composition: undefined }))))
    expect(batches.every(batch => batch.count === 1)).toBe(true)
  }
})

test("retained scope order agrees with regrouping on every frame across edits and rejected submissions", () => {
  for (let seed = 1; seed <= 16; seed++) {
    const next = random(seed)
    const pick = (count: number) => Math.floor(next() * count)
    const retained = new Compositor(), fresh = new Compositor()
    const bounds = { ...box }, clip = { bounds: { ...box } }
    const scopes = Array.from({ length: 8 }, () => new Composition(() => bounds))
    const opacity = () => [0, 0.25, 0.75, 1][pick(4)]
    for (let i = 0; i < scopes.length; i++) scopes[i].configure(scopes[i - 1], opacity())
    const backdrop = { sigma: 2, sampleThroughOpacity: true, sampleParent: false, measure: () => bounds }
    const custom = { passKind: 1, resourceId: 4, measure: () => bounds }
    let batches = publishBatches(Array.from({ length: 24 }, (_, start): Batch => ({
      start, count: 1, composition: scopes[pick(9)], clip: start % 2 ? clip : undefined,
      backdrop: start % 5 === 0 ? backdrop : undefined, custom: start % 5 === 3 ? custom : undefined,
    })))
    const surface = { ...viewport, originX: 0 }
    for (let step = 0; step < 64; step++) {
      const i = pick(scopes.length), scope = scopes[i]
      switch (pick(9)) {
        case 0: scope.configure(scope.parent, opacity()); break
        case 1: scope.parent = scopes[pick(i + 1) - 1]; break
        case 2: invalidateComposition(scope); break
        case 3: backdrop.sampleThroughOpacity = !backdrop.sampleThroughOpacity; break
        case 4: backdrop.sampleParent = !backdrop.sampleParent; break
        case 5: bounds.x = pick(70) - 5; clip.bounds.height = pick(22); break
        case 6: surface.originX = pick(10) - 5; surface.pixelWidth = [64, 96][pick(2)]; break
        case 7: batches = publishBatches([...batches.slice(1), batches[0]]); break
        case 8: retained.invalidate(); fresh.invalidate(); break
      }
      const raw = [...batches]
      expect(samplesContentBackdrop(batches)).toBe(samplesContentBackdrop(raw))
      const a = retained.plan(batches, surface), b = fresh.plan(raw, surface)
      expect(a.commands).toEqual(b.commands)
      expect(a.retained).toEqual(b.retained)
      expect(a.customPasses).toEqual(b.customPasses)
      expect(a.textureBytes).toBe(b.textureBytes)
      expect(a.backdropSize).toEqual(b.backdropSize)
      expect(a.backdropFilterSize).toEqual(b.backdropFilterSize)
      if (pick(4)) { a.commit(); b.commit() }
    }
  }
})

test("visible spans fold left across every opaque scope and culled pass boundary", () => {
  const scope = new Composition()
  const hidden = { sigma: 1, measure: () => ({ ...box, width: 0 }) }
  const textures = [undefined, 1, 2]
  const ranges = (batches: Batch[]) => new Compositor().plan(publishBatches(batches), viewport).commands
    .map(command => {
      if ("kind" in command) throw new Error("Unexpected pass")
      return [command.start, command.count, command.texture]
    })
  for (let code = 0; code < 3 ** 5; code++) {
    const raw = Array.from({ length: 5 }, (_, start) => ({
      start, count: 1, texture: textures[Math.floor(code / 3 ** start) % 3],
    }))
    const flat = ranges(raw)
    for (let split = 1; split < raw.length; split++) {
      expect(ranges([...raw.slice(0, split), ...raw.slice(split).map(b => ({ ...b, composition: scope }))])).toEqual(flat)
      expect(ranges([...raw.slice(0, split), { start: split, count: 1, backdrop: hidden }, ...raw.slice(split)])).toEqual(flat)
    }
  }
})

test("only the current submission may publish captures after resize, rejection or a late commit", () => {
  const scope = new Composition()
  scope.opacity = 0.5
  const batches = publishBatches([{ composition: scope, start: 0, count: 1 }])
  for (const reject of ["drop", "invalidate", "supersede"]) {
    const compositor = new Compositor()
    const prepare = (pixelWidth = viewport.pixelWidth) => compositor.beginFrame(batches, { ...viewport, pixelWidth })
    prepare().commit()
    const stale = prepare(32)
    if (reject === "invalidate") { compositor.invalidate(); stale.commit() }
    if (reject === "supersede") { prepare(96); stale.commit() }
    const retry = prepare(32)
    expect(retry.commands).toMatchObject([{ capture: true }])
    retry.commit()
    stale.commit()
    expect(prepare(32).commands).toMatchObject([{ capture: false }])
  }
})

test("a later join cannot mutate the committed dependencies of an earlier span", () => {
  for (const separator of ["custom", "backdrop", "clip"]) {
    const compositor = new Compositor()
    const scope = new Composition()
    const visible = { ...box }
    const custom = { passKind: 1, resourceId: 2, measure: () => visible }
    const backdrop = { sigma: 3, measure: () => visible }
    const batches = publishBatches([
      { start: 0, count: 1 },
      { start: 4, count: 1, custom: separator === "custom" ? custom : undefined,
        backdrop: separator === "custom" ? undefined : backdrop,
        clip: separator === "clip" ? { bounds: visible } : undefined },
      { start: 0, count: 1, composition: scope },
      { start: 1, count: 1 },
    ])
    for (const width of [16, 0, 16, 0]) {
      visible.width = width
      scope.opacity = width ? 1 : 0
      const frame = compositor.plan(batches, viewport)
      if (!width) expect(frame.commands).toMatchObject([{ start: 0, count: 2 }])
      frame.commit()
    }
  }
})
