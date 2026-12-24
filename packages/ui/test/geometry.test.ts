import { expect, test } from "bun:test"
import { Col, Overlay, Rect, createGeometry, createOverlayAnchor, signal, type Accessor, type ViewGeometry } from "../src"
import { GeometryQueries, type GeometryRequest } from "../src/runtime/geometry"
import { createPointerScene, random, stubScene } from "./harness"

test("one moving anchor resolves only its distinct presentation queries", () => {
  const app = stubScene(undefined, false)
  const refs = Array.from({ length: 128 }, () => createOverlayAnchor())
  const position = signal(0)
  const selected = signal(refs[0])
  const reads: Accessor<ViewGeometry | undefined>[] = []
  let layout!: Accessor<ViewGeometry | undefined>
  let dynamic!: Accessor<ViewGeometry | undefined>
  try {
    app.scene.update(() => {
      for (const ref of refs) reads.push(createGeometry(ref))
      for (let i = 0; i < 64; i++) reads.push(createGeometry(refs[0]))
      dynamic = createGeometry(selected.get)
      layout = createGeometry(refs[0], { mode: "layout" })
      return Col({ children: refs.map((anchorRef, index) => Rect({
        anchorRef, width: 8, height: 1, transform: index === 0 ? { translateX: position } : undefined,
      })) })
    })
    app.settle()
    const original = layout()
    const stationary = reads[1]()
    position.set(7)
    app.settle()
    expect(reads[0]()?.frame.x).toBe(7)
    expect(reads.at(-1)!()?.frame.x).toBe(7)
    expect(layout()).toBe(original)
    expect(reads[1]()).toBe(stationary)

    selected.set(refs[1])
    app.settle()
    expect(dynamic()?.frame).toEqual(stationary?.frame)
  } finally {
    app.scene.dispose()
  }
})

test("relative geometry ignores the common transform, including a singular one", () => {
  const app = stubScene(undefined, false)
  const a = createOverlayAnchor()
  const b = createOverlayAnchor()
  const scale = signal(1)
  const offset = signal(0)
  let world!: Accessor<ViewGeometry | undefined>
  let relative!: Accessor<ViewGeometry | undefined>
  try {
    app.scene.update(() => {
      world = createGeometry(a)
      relative = createGeometry(a, { relativeTo: b })
      return Col({ transform: { scale, origin: { x: 0, y: 0 } }, children: [
        Rect({ anchorRef: a, width: 8, height: 4, transform: { translateX: offset } }),
        Rect({ anchorRef: b, width: 8, height: 4 }),
      ] })
    })
    app.settle()
    const original = relative()
    scale.set(0)
    app.settle()
    expect(relative()).toBe(original)
    expect(world()?.localPoint({ x: 0, y: 0 })).toBeUndefined()

    offset.set(3)
    app.settle()
    expect(relative()?.frame.x).toBe(3)
  } finally {
    app.scene.dispose()
  }
})

test("resizing a reference keeps relative positions, and world geometry retains subpixel changes", () => {
  const app = stubScene(undefined, false)
  const a = createOverlayAnchor()
  const b = createOverlayAnchor()
  const width = signal(12)
  const position = signal(16)
  let world!: Accessor<ViewGeometry | undefined>
  let relative!: Accessor<ViewGeometry | undefined>
  try {
    app.scene.update(() => {
      world = createGeometry(a)
      relative = createGeometry(a, { relativeTo: b })
      createGeometry(b, { mode: "layout" })
      return Col({ align: "start", children: [
        Rect({ anchorRef: a, width: 8, height: 4, transform: { translateX: position } }),
        Col({ anchorRef: b, get width() { return width.get() }, height: 8 }),
      ] })
    })
    app.settle()
    const before = relative()
    width.set(20)
    app.settle()
    expect(relative()).toBe(before)
    position.set(16 + 1e-9)
    app.settle()
    expect(world()?.frame.x).toBe(16 + 1e-9)
    expect(relative()?.frame.x).toBe(16 + 1e-9)
  } finally {
    app.scene.dispose()
  }
})

test("numeric changes keep dependencies, and rebinding preserves equal snapshots and releases old sources", () => {
  const queries = new GeometryQueries(() => {})
  const a = createOverlayAnchor()
  const b = createOverlayAnchor()
  const first = signal<ViewGeometry | undefined>(undefined)
  const second = signal<ViewGeometry | undefined>(undefined)
  let reads = 0
  let tracks = 0
  let x = 0
  const publish = () => queries.publish((request, track) => {
    tracks++
    track(request.anchor!)
    return () => {
      reads++
      return { width: 2, height: 3, matrix: [1, 0, 0, 1, x, 0] }
    }
  })
  queries.bind(first, a)
  queries.bind(second, b)
  publish()
  const initial = first.get()
  reads = tracks = 0
  queries.bind(first, b)
  publish()
  expect(first.get()).toBe(initial)
  expect(queries.observes(a)).toBe(false)
  queries.invalidate(a)
  publish()
  expect(reads).toBe(0)
  x = 1
  queries.invalidate(b)
  queries.invalidate(b)
  publish()
  expect([reads, tracks]).toEqual([1, 0])
  expect(first.get()).toBe(second.get())
  queries.release(first)
  queries.release(second)
  publish()
  expect(first.get()).toBeUndefined()
  expect(second.get()).toBeUndefined()
  expect(queries.observes(b)).toBe(false)
})

test("subscribed geometry stays consistent across mixed layout, placement, transform, and binding edits", () => {
  for (let seed = 1; seed <= 16; seed++) {
    const next = random(seed)
    const pick = (n: number) => Math.floor(next() * n)
    const app = createPointerScene(160, 120)
    const a = createOverlayAnchor(), b = createOverlayAnchor(), panel = createOverlayAnchor()
    const missing = createOverlayAnchor()
    const gap = signal(1), padding = signal(2), width = signal(20), translate = signal(0), rotation = signal(0)
    const scale = signal(1), referenceScale = signal(1), clip = signal(false), attach = signal(true), open = signal(true)
    const selected = signal(a)
    const requests = (): GeometryRequest[] => [
      { anchor: a, mode: "layout" }, { anchor: b, mode: "layout" }, { anchor: panel, mode: "layout" },
      { anchor: a, mode: "presentation" }, { anchor: b, mode: "presentation" },
      { anchor: a, mode: "presentation", relativeTo: b }, { anchor: b, mode: "presentation", relativeTo: a },
      { anchor: panel, mode: "presentation", relativeTo: b }, { anchor: b, mode: "presentation", relativeTo: panel },
      { anchor: selected.get(), mode: "presentation", relativeTo: a },
    ]
    let views: Accessor<ViewGeometry | undefined>[] = []
    try {
      app.scene.update(() => {
        views = requests().map((_, i) => createGeometry(() => requests()[i].anchor, () => {
          const q = requests()[i]
          return q.mode === "layout" ? { mode: "layout" } : { relativeTo: q.relativeTo }
        }))
        return Col({ get padding() { return padding.get() }, get gap() { return gap.get() },
          transform: { scale, origin: { x: 0, y: 0 } }, children: [
            Col({ get anchorRef() { return attach.get() ? a : undefined }, get width() { return width.get() },
              get clip() { return clip.get() }, height: 16, transform: { translateX: translate }, children:
                Rect({ anchorRef: b, width: 8, height: 6, transform: { rotation, scale: referenceScale } }),
            }),
            Overlay({ get open() { return open.get() }, placement: { kind: "anchor", anchor: a },
              width: 20, children: Rect({ anchorRef: panel, width: 12, height: 8 }),
            }),
          ],
        })
      })
      const edits = [
        () => gap.set(pick(9)), () => padding.set(pick(12)), () => width.set(12 + pick(33)),
        () => translate.set(10 + pick(6) * 1e-8), () => rotation.set(pick(8) * Math.PI / 4),
        () => scale.set(pick(3)), () => referenceScale.set(pick(3)), () => clip.set(!clip.get()),
        () => attach.set(!attach.get()), () => open.set(!open.get()), () => selected.set([a, b, panel, missing][pick(4)]),
      ]
      for (let step = 0; step < 55; step++) {
        if (step) for (let i = 0, editsThisFrame = 1 + pick(3); i < editsThisFrame; i++) edits[pick(edits.length)]()
        app.tick(step * 16)
        const aAttached = attach.get()
        const panelOpen = open.get()
        expect(views[0]() !== undefined).toBe(aAttached)
        expect(views[1]() !== undefined).toBe(true)
        expect(views[2]() !== undefined).toBe(panelOpen && aAttached && scale.get() !== 0)
        for (const view of views) {
          const v = view()
          if (!v) continue
          expect(Number.isFinite(v.size.width)).toBe(true)
          expect(Number.isFinite(v.size.height)).toBe(true)
          expect(Number.isFinite(v.frame.x)).toBe(true)
          expect(Number.isFinite(v.frame.y)).toBe(true)
          const p = v.point({ x: 3, y: 7 })
          const back = v.localPoint(p)
          if (back) {
            expect(back.x).toBeCloseTo(3, 4)
            expect(back.y).toBeCloseTo(7, 4)
          }
        }
      }
    } finally {
      app.dispose()
    }
  }
})
