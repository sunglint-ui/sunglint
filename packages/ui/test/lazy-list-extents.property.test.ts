import { expect, spyOn, test } from "bun:test"
import { Col, LazyList, Rect, Row, createScrollController, createSignal } from "../src"
import { ListEntry, ListIndex, SparseUniformIndex } from "../src/layout/list-index"
import { createLayout } from "../src/layout/engine"
import { viewportLayoutOf } from "../src/layout/protocol"
import { noText, random, stubScene } from "./harness"

function spliceSnapshot<T>(items: readonly T[], start: number, deleteCount: number, inserted: readonly T[] = []): T[] {
  const next = items.slice()
  next.splice(start, deleteCount, ...inserted)
  return next
}

// With exact estimates, recycling and the order of previous edits cannot affect a row's prefix sum.
test.each(["vertical", "horizontal", "both"] as const)("a %s LazyList agrees with the current row extents after edits", axis => {
  for (let seed = 1; seed <= 24; seed++) {
    const next = random(seed)
    const app = stubScene({ width: 8, height: 8 })
    const controller = createScrollController()
    const [rows, setRows] = createSignal<readonly number[]>([0, 1, 2])
    const [gap, setGap] = createSignal(0)
    const horizontal = axis === "horizontal"
    const extent = (id: number, index: number) => 10 + index + Math.floor(id / 4) % 3
    let id = 3
    try {
      app.scene.update(() => LazyList({
        axis, controller, overscan: 0, get gap() { return gap() }, get items() { return rows() },
        itemKey: item => item, estimatedItemHeight: extent, estimatedItemWidth: extent,
        renderItem: (item, index) => Rect({ id: item,
          get width() { return horizontal ? extent(item, index()) : 8 },
          get height() { return horizontal ? 8 : extent(item, index()) },
        }),
      }))
      const check = () => {
        app.settle()
        const list = app.tree.root.layoutChildren[0]
        const starts = new Map<number, number>()
        let end = 0
        rows().forEach((item, index) => {
          if (index) end += gap()
          starts.set(item, end)
          end += extent(item, index)
        })
        expect(horizontal ? list.contentWidth : list.contentHeight).toBe(end)
        for (const row of list.layoutChildren) {
          const key = row.spec.props.id as number
          expect(row.bounds[horizontal ? "x" : "y"]).toBe(starts.get(key)!)
          expect(row.bounds[horizontal ? "width" : "height"]).toBe(extent(key, rows().indexOf(key)))
        }
      }
      check()
      controller.scrollToEnd()
      check()
      const replace = (start: number, removed: number, ...inserted: number[]) => {
        setRows(spliceSnapshot(rows(), start, removed, inserted))
      }
      replace(0, 0, id++)
      check()
      for (let step = 0; step < 45; step++) {
        const items = rows()
        const at = Math.floor(next() * (items.length + 1))
        switch (Math.floor(next() * 7)) {
          case 0: replace(at, 0, id++); break
          case 1: replace(at, 1); break
          case 2: setRows(items.slice().reverse()); break
          case 3: replace(at, 1, id++); break
          case 4: setGap(Math.floor(next() * 4)); break
          case 5: if (items.length) controller.scrollTo(items[at % items.length]); break
          case 6: replace(at, 0, id++); replace(0, 1); break
        }
        check()
      }
    } finally {
      app.scene.dispose()
    }
  }
})

test("gap-only updates reuse existing row extents without re-running estimates", () => {
  const app = stubScene({ width: 100, height: 100 })
  const [rows] = createSignal<readonly number[]>(Array.from({ length: 10_000 }, (_, i) => i))
  const [gap, setGap] = createSignal(0)
  let estimates = 0
  let mounts = 0
  try {
    app.scene.update(() => LazyList({
      get items() { return rows() },
      get gap() { return gap() },
      overscan: 0,
      itemKey: id => id,
      estimatedItemHeight: () => { estimates++; return 20 },
      renderItem: () => { mounts++; return Rect({ height: 20 }) },
    }))
    app.settle()
    const list = app.tree.root.layoutChildren[0]
    expect(list.layoutChildren).toHaveLength(6)
    expect(estimates).toBe(10_000)

    estimates = mounts = 0
    setGap(4)
    app.settle()
    expect({ estimates, mounts }).toEqual({ estimates: 0, mounts: 0 })
    expect(list.contentHeight).toBe(10_000 * 20 + 9_999 * 4)
  } finally {
    app.scene.dispose()
  }
})

test.each([0, 4, 6])("an edit rejects duplicate key %i across its retained prefix, replacement and suffix", duplicate => {
  const app = stubScene()
  const [rows, setRows] = createSignal<readonly number[]>([0, 1, 2, 3, 4, 5, 6])
  try {
    app.scene.update(() => LazyList({ get items() { return rows() }, itemKey: id => id,
      estimatedItemHeight: 20, renderItem: () => Rect({ height: 20 }) }))
    app.settle()
    setRows(spliceSnapshot(rows(), 3, 2, [4, duplicate]))
    expect(() => app.settle()).toThrow(`Duplicate LazyList item key: ${duplicate}`)
  } finally {
    app.scene.dispose()
  }
})

test("moving recycled rows keeps index-independent widths and forgets widths measured from the old index", () => {
  const app = stubScene({ width: 8, height: 8 })
  const controller = createScrollController()
  const [rows, setRows] = createSignal<readonly number[]>([0, 1, 2])
  try {
    app.scene.update(() => LazyList({ axis: "both", controller, overscan: 0, get items() { return rows() },
      itemKey: id => id, estimatedItemHeight: 20, renderItem: (id, index) => Rect({
        height: 20, measureWidth: () => id === 1 ? 64 : id === 0 && index() === 0 ? 140 : 8,
      }),
    }))
    app.settle()
    controller.scrollTo(1, { align: "start" })
    app.settle()
    controller.scrollToEnd()
    app.settle()
    expect(controller.horizontalMetrics.get().contentWidth).toBe(140)
    setRows(spliceSnapshot(rows(), 0, 0, [3]))
    app.settle()
    expect(controller.horizontalMetrics.get().contentWidth).toBe(64)
    controller.scrollTo(0)
    app.settle()
    expect(controller.horizontalMetrics.get().contentWidth).toBe(64)
  } finally {
    app.scene.dispose()
  }
})

test("a replacement item with a recycled key starts from its own estimate", () => {
  const app = stubScene({ width: 8, height: 8 })
  const controller = createScrollController()
  const original = [{ key: 0, size: 32 }, { key: 1, size: 20 }, { key: 2, size: 20 }]
  const [rows, setRows] = createSignal<readonly typeof original[number][]>(original)
  try {
    app.scene.update(() => LazyList({ controller, get items() { return rows() }, overscan: 0,
      itemKey: item => item.key, estimatedItemHeight: () => 20, renderItem: item => Rect({ height: item.size }) }))
    app.settle()
    controller.scrollToEnd()
    app.settle()
    expect(controller.metrics.get().contentHeight).toBe(72)
    setRows(spliceSnapshot(rows(), 0, 1, [{ key: 0, size: 55 }]))
    app.settle()
    expect(controller.metrics.get().contentHeight).toBe(60)
    controller.scrollToStart()
    app.settle()
    expect(controller.metrics.get().contentHeight).toBe(95)
  } finally {
    app.scene.dispose()
  }
})

test("head, interior and tail page edits keep the anchor and replace only the edited index range", () => {
  const app = stubScene({ width: 100, height: 100 })
  const controller = createScrollController()
  const [rows, setRows] = createSignal(Array.from({ length: 10_000 }, (_, i) => i))
  let mounts = 0
  const edits = spyOn(ListIndex.prototype, "replace")
  try {
    app.scene.update(() => LazyList({ get items() { return rows() }, itemKey: item => item,
      controller, overscan: 0, estimatedItemHeight: () => 20,
      renderItem: item => { mounts++; return Rect({ id: item, height: 20 }) },
    }))
    app.settle()
    controller.scrollToOffset({ y: 100_007 })
    app.settle()
    const list = app.tree.root.layoutChildren[0]
    const anchor = list.layoutChildren.find(row => row.spec.props.id === 5_000)!
    const page = Array.from({ length: 65 }, (_, i) => -i - 1)
    for (const at of [0, 3_217, 10_000]) {
      for (const insert of [true, false]) {
        mounts = 0
        edits.mockClear()
        setRows(spliceSnapshot(rows(), at, insert ? 0 : page.length, insert ? page : []))
        app.settle()
        expect(edits.mock.calls.map(([start, removed, rows]) => [start, removed, rows.size]))
          .toEqual([[at, insert ? 0 : page.length, insert ? page.length : 0]])
        expect(mounts).toBe(0)
        expect(list.layoutChildren).toContain(anchor)
        expect(anchor.bounds.y - controller.metrics.get().offset).toBe(-7)
        expect(list.contentHeight).toBe(rows().length * 20)
      }
    }
  } finally {
    edits.mockRestore()
    app.scene.dispose()
  }
})

test("constant-estimate LazyList uses SparseUniformIndex across head, interior and tail edits with anchor preservation", () => {
  const app = stubScene({ width: 100, height: 100 })
  const controller = createScrollController()
  const [rows, setRows] = createSignal(Array.from({ length: 10_000 }, (_, i) => i))
  let mounts = 0
  const edits = spyOn(ListIndex.prototype, "replace")
  try {
    app.scene.update(() => LazyList({ get items() { return rows() }, itemKey: item => item,
      controller, overscan: 0, estimatedItemHeight: 20,
      renderItem: item => { mounts++; return Rect({ id: item, height: 20 }) },
    }))
    app.settle()
    expect(edits).not.toHaveBeenCalled()
    controller.scrollToOffset({ y: 100_007 })
    app.settle()
    const list = app.tree.root.layoutChildren[0]
    const anchor = list.layoutChildren.find(row => row.spec.props.id === 5_000)!
    const page = Array.from({ length: 65 }, (_, i) => -i - 1)
    for (const at of [0, 3_217, 10_000]) {
      for (const insert of [true, false]) {
        mounts = 0
        edits.mockClear()
        setRows(spliceSnapshot(rows(), at, insert ? 0 : page.length, insert ? page : []))
        app.settle()
        expect(edits).not.toHaveBeenCalled()
        expect(mounts).toBe(0)
        expect(list.layoutChildren).toContain(anchor)
        expect(anchor.bounds.y - controller.metrics.get().offset).toBe(-7)
        expect(list.contentHeight).toBe(rows().length * 20)
      }
    }
  } finally {
    edits.mockRestore()
    app.scene.dispose()
  }
})

test("a default parameter can read a moved index even when the estimate has arity one", () => {
  const app = stubScene({ width: 5, height: 5 })
  const [rows, setRows] = createSignal(Array.from({ length: 400 }, (_, i) => i))
  const size = (item: number, index: number) => 10 + Math.abs(item + index) % 4
  const estimate = (item: number, index = 0) => size(item, index)
  try {
    expect(estimate.length).toBe(1)
    app.scene.update(() => LazyList({ get items() { return rows() }, itemKey: item => item, overscan: 0,
      estimatedItemHeight: estimate, renderItem: (item, index) => Rect({ get height() { return size(item, index()) } }),
    }))
    app.settle()
    setRows(spliceSnapshot(rows(), 0, 0, [-1]))
    app.settle()
    expect(app.tree.root.layoutChildren[0].contentHeight).toBe(rows().reduce((sum, item, i) => sum + size(item, i), 0))
  } finally { app.scene.dispose() }
})

test.each(["key", "estimate"])("a failed %s callback leaves the previous positions available for a retry", failure => {
  const app = stubScene()
  const initial = Array.from({ length: 750 }, (_, i) => i)
  const [rows, setRows] = createSignal(initial)
  try {
    const read = (kind: string, item: number, result: number) => {
      if (item === -2 && failure === kind) throw new Error("invalid row")
      return result
    }
    app.scene.update(() => LazyList({ get items() { return rows() }, itemKey: id => read("key", id, id),
      estimatedItemHeight: (id: number) => read("estimate", id, 20), renderItem: () => Rect({ height: 20 }),
    }))
    app.settle()
    const list = app.tree.root.layoutChildren[0]
    const order = viewportLayoutOf(list)!.items!
    setRows(spliceSnapshot(initial, 0, 1, [-1, -2]))
    // Drive the viewport directly so the scene stays available after a rejected edit.
    expect(() => createLayout(0, undefined, noText).layoutViewport(list, {
      offset: 0, offsetX: 0, preserveOffset: true, followEnd: false, retain: [],
    })).toThrow("invalid row")
    expect(order.itemIndex(0)).toBe(0)
    expect(order.itemIndex(-1)).toBeUndefined()
    setRows(spliceSnapshot(initial, 0, 0, [-3]))
    app.settle()
    expect(order.itemIndex(0)).toBe(1)
    expect(order.itemIndex(-3)).toBe(0)
    expect(list.contentHeight).toBe(20 * 751)
  } finally { app.scene.dispose() }
})

test("replacing the renderer releases sizes measured by offscreen rows", () => {
  const app = stubScene({ width: 40, height: 24 })
  const controller = createScrollController()
  const rows = Array.from({ length: 100 }, (_, i) => i)
  const renderers = [20, 8].map(height => (id: number) => Rect({ id, height }))
  const [version, setVersion] = createSignal(0)
  try {
    app.scene.update(() => LazyList({ items: rows, itemKey: id => id, get renderItem() { return renderers[version()] },
      estimatedItemHeight: 8, controller, overscan: 0 }))
    app.settle()
    controller.scrollToEnd()
    app.settle()
    const list = app.tree.root.children[0]
    expect(list.children.every(row => Number(row.spec.props.id) > 90)).toBe(true)
    expect(list.contentHeight).toBeGreaterThan(rows.length * 8)
    setVersion(1)
    app.settle()
    expect(list.contentHeight).toBe(rows.length * 8)
    expect(list.children.every(row => row.bounds.height === 8)).toBe(true)
  } finally { app.scene.dispose() }
})

test("the logical order updates when two row keys return the same concrete host", () => {
  const app = stubScene()
  const [rows, setRows] = createSignal([1, 2])
  try {
    app.scene.update(() => {
      const shared = Rect({ height: 10 })
      return LazyList({ get items() { return rows() }, itemKey: id => id, renderItem: () => shared, estimatedItemHeight: 10 })
    })
    app.settle()
    const list = app.tree.root.children[0]
    const order = viewportLayoutOf(list)!.items!
    const host = list.children[0]
    expect(order.itemKey(host)).toBe(2)
    setRows([2, 1])
    app.settle()
    expect(list.children[1] === host).toBe(true)
    expect(order.itemIndex(1)).toBe(1)
    expect(order.itemKey(host)).toBe(1)
  } finally { app.scene.dispose() }
})

test("a range edit preserves slots in distant blocks even after repeated alternating edits", () => {
  const index = new ListIndex()
  const entries = Array.from({ length: 10_000 }, (_, i) => new ListEntry(i, i, 20))
  const keyed = (rows: ListEntry[]) => new Map(rows.map(row => [row.key, row] as const))
  index.replace(0, 0, keyed(entries), 0)
  let key = 10_000
  for (let round = 0; round < 5; round++) {
    for (const at of [0, 3_400, entries.length]) {
      const page = Array.from({ length: 70 }, () => new ListEntry(++key, key, 20))
      const original = entries.map(row => row.block)
      const untouched = (row: ListEntry, i: number) => row.block === original[i]
      index.replace(at, 0, keyed(page), 0)
      expect(entries.filter(untouched).length).toBeGreaterThan(entries.length - 512)
      expect(index.get(5_000)?.index).toBe(5_000 + (at <= 5_000 ? page.length : 0))
      index.replace(at, page.length, new Map(), 0)
      expect(entries.filter(untouched).length).toBeGreaterThan(entries.length - 512)
      expect(index.get(5_000)?.index).toBe(5_000)
      expect(index.get(page[0].key)).toBeUndefined()
    }
  }
})

test("block splits, merges, resizes and inverse lookups agree with a flat prefix sum", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const next = random(seed)
    const index = new ListIndex()
    let key = 0
    let gap = 0
    const fresh = (n: number) => Array.from({ length: n }, () => ({ id: ++key, size: Math.floor(next() * 20) / 4 }))
    const makeEntries = (rows: { id: number; size: number }[]) =>
      new Map(rows.map(row => [row.id, new ListEntry(row.id, row.id, row.size)] as const))
    const rows = fresh(700)
    for (let i = 60; i < 460; i++) rows[i].size = 0
    index.replace(0, 0, makeEntries(rows), gap)
    for (let step = 0; step < 85; step++) {
      const starts: number[] = []
      let end = 0
      for (const row of rows) { starts.push(end); end += row.size + gap }
      expect(index.total).toBe(rows.length ? end - gap : 0)
      expect(index.length).toBe(rows.length)
      if (rows.length) {
        for (let query = 0; query < 8; query++) {
          const i = Math.floor(next() * rows.length)
          expect(index.get(rows[i].id)?.index).toBe(i)
          expect(index.at(i).key).toBe(rows[i].id)
          expect(index.startOf(i)).toBe(starts[i])
          const offset = query % 2 ? starts[i] : next() * (end + 30) - 4
          let last = 0
          if (offset > 0) while (last + 1 < starts.length && starts[last + 1] <= offset) last++
          expect(index.indexAt(offset)).toBe(last)
          if (gap === 0) while (last > 0 && rows[last - 1].size === 0) last--
          expect(index.firstIndexAt(offset)).toBe(last)
        }
      }
      if (step % 5 === 0 && rows.length) {
        const i = Math.floor(next() * rows.length)
        rows[i].size = Math.floor(next() * 30) / 4
        index.set(index.at(i), rows[i].size)
      } else {
        const at = step % 3 === 0 ? 0 : step % 3 === 1 ? rows.length : Math.floor(next() * (rows.length + 1))
        const removed = Math.min(rows.length - at, Math.floor(next() * 180))
        const added = fresh(Math.floor(next() * 100))
        if (step % 7 === 0) gap = Math.floor(next() * 4) / 2
        rows.splice(at, removed, ...added)
        index.replace(at, removed, makeEntries(added), gap)
      }
    }
  }
})

test("a same-frame row height update is not skipped after a scroll invalidates the window", () => {
  const app = stubScene({ width: 80, height: 40 })
  const [offset, setOffset] = createSignal(0)
  const [rowHeight, setRowHeight] = createSignal(20)
  const rows = Array.from({ length: 20 }, (_, i) => i)
  try {
    app.scene.update(() => LazyList({
      items: rows, itemKey: id => id, estimatedItemHeight: 20, overscan: 0,
      get offset() { return offset() },
      renderItem: id => Rect({ id, width: 80, get height() { return id === 1 ? rowHeight() : 20 } }),
    }))
    app.settle()
    const list = app.tree.root.children[0]
    expect(list.contentHeight).toBe(400)

    // Scroll far enough to trigger scrollOnly window invalidation, then change row 1's height before the next tick.
    setOffset(20)
    app.settle()
    // Now row 1 is mounted; scroll to 25 (triggers scrollOnly invalidation past coverage [20..60]) and resize row 1 in the same tick.
    setOffset(25)
    setRowHeight(50)
    app.settle()
    const row1 = list.children.find(n => n.spec.props.id === 1)!
    expect(row1.bounds.height).toBe(50)
    expect(list.contentHeight).toBe(430)
  } finally { app.scene.dispose() }
})

test("SparseUniformIndex agrees bit-for-bit with a flat prefix sum across random overrides, zero extents, and gaps", () => {
  for (let seed = 1; seed <= 25; seed++) {
    const next = random(seed)
    const length = 120
    const estimate = 20
    let gap = seed % 3 === 0 ? 0 : (seed % 5) / 2
    const extents = new Array<number>(length).fill(estimate)
    const sparse = new SparseUniformIndex()
    sparse.reset(length, estimate, gap)

    const verify = () => {
      const starts: number[] = []
      let end = 0
      for (let i = 0; i < length; i++) {
        starts.push(end)
        end += extents[i] + gap
      }
      expect(sparse.total).toBe(length ? end - gap : 0)
      for (let i = 0; i < length; i++) {
        expect(sparse.extentAt(i)).toBe(extents[i])
        expect(sparse.startOf(i)).toBe(starts[i])
      }
      for (let q = 0; q < 24; q++) {
        const i = Math.floor(next() * length)
        const offset = q % 2 === 0 ? starts[i] : next() * (end + 25) - 5
        let expected = 0
        if (offset > 0) while (expected + 1 < length && starts[expected + 1] <= offset) expected++
        expect(sparse.indexAt(offset)).toBe(expected)
        let expectedFirst = expected
        if (gap === 0) while (expectedFirst > 0 && extents[expectedFirst - 1] === 0) expectedFirst--
        expect(sparse.firstIndexAt(offset)).toBe(expectedFirst)
      }
    }

    verify()
    for (let step = 0; step < 60; step++) {
      const idx = Math.floor(next() * length)
      const mode = Math.floor(next() * 4)
      const val = mode === 0 ? 0 : mode === 1 ? estimate : 4 + Math.floor(next() * 40)
      extents[idx] = val
      sparse.setExtent(idx, val)
      if (step % 15 === 0) {
        gap = (step / 15) % 2 === 0 ? 0 : 3
        sparse.setGap(gap)
      }
      verify()
    }
  }
})

test("1,000,000-row constant-estimate LazyList mounts, sorts, and toggles back in O(1) without ListIndex allocation", () => {
  const count = 1_000_000
  const forward = new Int32Array(count)
  const reversed = new Int32Array(count)
  const edgeFixed = new Int32Array(count)
  for (let i = 0; i < count; i++) {
    forward[i] = i
    reversed[i] = count - 1 - i
    edgeFixed[i] = i === 0 ? 0 : count - i
  }
  const app = stubScene({ width: 400, height: 360 })
  const controller = createScrollController()
  const [rows, setRows] = createSignal<ArrayLike<number> & readonly number[]>(forward as unknown as readonly number[])
  const edits = spyOn(ListIndex.prototype, "replace")
  try {
    const t0 = performance.now()
    app.scene.update(() => LazyList({
      get items() { return rows() },
      itemKey: id => id,
      estimatedItemHeight: 36,
      overscan: 72,
      controller,
      renderItem: id => Rect({ id, width: 400, height: 36 }),
    }))
    app.settle()
    const mountMs = performance.now() - t0
    const list = app.tree.root.layoutChildren[0]
    expect(edits).not.toHaveBeenCalled()
    expect(list.contentHeight).toBe(count * 36)
    expect(list.layoutChildren.length).toBeLessThan(20)
    expect(list.layoutChildren[0].spec.props.id).toBe(0)

    // Full reverse sort
    const t1 = performance.now()
    setRows(reversed as unknown as readonly number[])
    app.settle()
    const sortMs = performance.now() - t1
    expect(list.layoutChildren[0].spec.props.id).toBe(count - 1)
    expect(list.contentHeight).toBe(count * 36)

    // Edge-preserved sort (index 0 unchanged, 1..999_999 reversed)
    const t2 = performance.now()
    setRows(edgeFixed as unknown as readonly number[])
    app.settle()
    const edgeSortMs = performance.now() - t2
    expect(list.layoutChildren[0].spec.props.id).toBe(0)
    expect(list.layoutChildren[1].spec.props.id).toBe(count - 1)

    // Toggle back to original order
    const t3 = performance.now()
    setRows(forward as unknown as readonly number[])
    app.settle()
    const backMs = performance.now() - t3
    expect(list.layoutChildren[0].spec.props.id).toBe(0)
    expect(list.layoutChildren[1].spec.props.id).toBe(1)
    expect(edits).not.toHaveBeenCalled()

    // Each O(1) 1M-row operation should complete in a tiny fraction of the previous ~292 ms cost.
    expect(mountMs).toBeLessThan(200)
    expect(sortMs).toBeLessThan(100)
    expect(edgeSortMs).toBeLessThan(100)
    expect(backMs).toBeLessThan(100)
  } finally {
    edits.mockRestore()
    app.scene.dispose()
  }
})

test("ListIndex.replace handles removed > length/2 (single kept edge item) accurately", () => {
  const index = new ListIndex()
  const initial = Array.from({ length: 1_000 }, (_, i) => new ListEntry(i, i, 20))
  index.replace(0, 0, new Map(initial.map(r => [r.key, r])), 0)
  // Keep index 0, replace 1..999 with reversed entries (removed = 999 > 500).
  const reversed = new Map<number, ListEntry>()
  for (let i = 999; i >= 1; i--) reversed.set(i, new ListEntry(i, i, 20 + (i % 5)))
  index.replace(1, 999, reversed, 2)
  expect(index.length).toBe(1_000)
  expect(index.get(0)?.index).toBe(0)
  expect(index.get(999)?.index).toBe(1)
  expect(index.get(1)?.index).toBe(999)
  expect(index.at(0).key).toBe(0)
  expect(index.at(1).key).toBe(999)
  expect(index.at(999).key).toBe(1)
})

test('height="100%" resolves on root and stretched Row->Col->LazyList without collapsing to 0 rows', () => {
  const app = stubScene({ width: 800, height: 600 })
  const items = Array.from({ length: 100 }, (_, i) => i)
  try {
    app.scene.update(() => Row({
      width: "100%",
      height: "100%",
      align: "stretch",
      children: [
        Rect({ width: 200, height: "100%" }),
        Col({
          grow: 1,
          height: "100%",
          children: [
            LazyList({
              width: "100%",
              height: "100%",
              items,
              itemKey: id => id,
              estimatedItemHeight: 40,
              overscan: 0,
              renderItem: id => Rect({ id, width: "100%", height: 40 }),
            }),
          ],
        }),
      ],
    }))
    app.settle()
    const row = app.tree.root.layoutChildren[0]
    const sidebar = row.layoutChildren[0]
    const col = row.layoutChildren[1]
    const list = col.layoutChildren[0]
    expect(row.bounds.height).toBe(600)
    expect(sidebar.bounds.height).toBe(600)
    expect(col.bounds.height).toBe(600)
    expect(list.bounds.height).toBe(600)
    expect(list.layoutChildren.length).toBeGreaterThanOrEqual(15)
  } finally {
    app.scene.dispose()
  }
})
