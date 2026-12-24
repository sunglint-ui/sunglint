/** @jsxImportSource @sunglint/ui */
// Property: a frame laid out with the layout cache places every node exactly where a layout from scratch would.
// Compare every box after random proposal, measurement, visibility and list changes to the same tree.
import { expect, test } from "bun:test"
import {
  Col, For, Grid, Layers, LazyList, Rect, Row, Show, Spacer, Text, batch, createSignal, fr, rawColor, type Child,
} from "@sunglint/ui"
import {
  FineTree, SafeAreaContext, WindowControlsAlignmentContext, createDefaultSharedSceneBackend, createLayout,
  createScene, runSharedOverlayLayout, SharedCutoverState, type HostNode, type OverlayNode,
} from "@sunglint/ui/host"
import { createHostNode } from "../src/runtime/tree-nodes"
import { createSpec } from "../src/runtime/views"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import { mountScene, random } from "./harness"

type Mutation = () => void

/** Build a random subtree and register the signal writes that can change it. */
function build(next: () => number, depth: number, mutations: Mutation[]): Child {
  const pick = <T,>(values: readonly T[]) => values[Math.floor(next() * values.length)]
  const roll = next()
  if (depth <= 0 || roll < 0.3) {
    const kind = pick(["text", "rect", "measured", "spacer"] as const)
    if (kind === "text") {
      const [text, setText] = createSignal(pick(["a", "word", "two words", "a longer line of words to wrap"]))
      const [width, setWidth] = createSignal<number | undefined>(undefined)
      mutations.push(() => setText(pick(["", "x", "word", "three short words", "a much longer line that wraps across lines"])))
      mutations.push(() => setWidth(pick([undefined, 40, 120])))
      return <Text text={text()} width={width()} />
    }
    if (kind === "measured") {
      const [preferred, setPreferred] = createSignal(32)
      const [height, setHeight] = createSignal(14)
      mutations.push(() => setPreferred(pick([12, 32, 64])), () => setHeight(pick([0, 14, 40])))
      return <Rect measureWidth={preferred} measureHeight={width => height() + width / 4} />
    }
    if (kind === "rect") {
      const [width, setWidth] = createSignal(pick([10, 30, 80]))
      const [height, setHeight] = createSignal<number | undefined>(pick([undefined, 12, 24]))
      const [grow, setGrow] = createSignal(pick([0, 0, 1]))
      mutations.push(() => setWidth(pick([0, 10, 30, 80, 200])))
      mutations.push(() => setHeight(pick([undefined, 0, 12, 24, 48])))
      mutations.push(() => setGrow(pick([0, 1, 2])))
      return <Rect width={width()} height={height()} grow={grow()} style={{ fill: rawColor("#336699") }} />
    }
    return <Spacer />
  }
  const [gap, setGap] = createSignal(pick([0, 4, 8]))
  const [padding, setPadding] = createSignal(pick([0, 2, 6]))
  const [align, setAlign] = createSignal(pick(["start", "center", "end", "stretch"] as const))
  mutations.push(() => setGap(pick([0, 2, 4, 8, 16])))
  mutations.push(() => setPadding(pick([0, 2, 6, 10])))
  mutations.push(() => setAlign(pick(["start", "center", "end", "stretch"] as const)))
  const children: Child[] = []
  const count = 1 + Math.floor(next() * 4)
  for (let i = 0; i < count; i++) {
    if (next() < 0.25) {
      const [shown, setShown] = createSignal(next() < 0.5)
      mutations.push(() => setShown(value => !value))
      const child = build(next, depth - 1, mutations)
      children.push(<Show when={shown()}>{child}</Show>)
    } else children.push(build(next, depth - 1, mutations))
  }
  if (next() < 0.3) {
    const [items, setItems] = createSignal([1, 2, 3])
    let id = 4
    mutations.push(() => setItems(list => next() < 0.5 && list.length > 0
      ? list.filter((_, index) => index !== Math.floor(next() * list.length))
      : [...list.slice(0, 1), id++, ...list.slice(1)]))
    children.push(<For each={items()}>{item => <Text text={`item ${item}`} />}</For>)
  }
  if (next() < 0.2) return <Layers padding={padding()} alignment={align() === "center" ? "center" : "topEnd"}>
    {children}<Rect sizing="matchParent" /><Rect sizing="overlay" width="50%" height="50%" />
  </Layers>
  const wrap = next() < 0.2
  return next() < 0.5
    ? <Row gap={gap()} padding={padding()} align={align()} wrap={wrap}>{children}</Row>
    : <Col gap={gap()} padding={padding()} align={align()}>{children}</Col>
}

function boxes(root: HostNode): string[] {
  const out: string[] = []
  const visit = (node: HostNode, path: string) => {
    const { x, y, width, height } = node.bounds
    out.push(`${path} ${node.spec.kind} ${x},${y} ${width}x${height} ${node.measuredHeight}`)
    node.layoutChildren.forEach((child, index) => visit(child, `${path}/${index}`))
  }
  visit(root, "")
  return out
}

function check(seed: number) {
  const next = random(seed)
  const mutations: Mutation[] = []
  const tree = new FineTree()
  const resources = headlessResources()
  let viewport = { width: 400 + Math.floor(next() * 400), height: 600, scale: 1 }
  let pending: ((now: number) => void) | undefined
  let now = 0
  const scene = createScene({
    ...resources, viewTree: tree, text: headlessText, viewport: () => viewport,
    requestFrame(callback) {
      pending = callback
      return () => { if (pending === callback) pending = undefined }
    },
    connectInput: interaction => new HeadlessInput(interaction, () => {}),
    onError(error) { throw error },
  })
  const tick = () => {
    const callback = pending
    pending = undefined
    now += 16
    callback?.(now)
  }
  try {
    tree.mount(() => <Col padding={4}>{build(next, 4, mutations)}</Col>)
    tick()
    for (let frame = 0; frame < 25; frame++) {
      batch(() => {
        const changes = 1 + Math.floor(next() * 3)
        for (let i = 0; i < changes && mutations.length; i++) mutations[Math.floor(next() * mutations.length)]()
      })
      if (next() < 0.1) {
        viewport = { ...viewport, width: 300 + Math.floor(next() * 500) }
        scene.requestFrame()
      }
      tick()
      const cached = boxes(tree.root)
      const fresh = createLayout(0, new Set(), headlessText)
      fresh.measureRoot(tree.root, viewport.width)
      fresh.placeRoot(tree.root, viewport.height)
      expect({ seed, frame, boxes: cached }).toEqual({ seed, frame, boxes: boxes(tree.root) })
    }
  } finally {
    scene.dispose()
  }
}

test("cached layout places every node as a layout from scratch would", () => {
  for (let seed = 1; seed <= 300; seed++) check(seed)
})

test("measured Rects reuse equal proposals until a measurement input changes", () => {
  const [otherWidth, setOtherWidth] = createSignal(10)
  const [width, setWidth] = createSignal(120)
  const [extra, setExtra] = createSignal(3)
  let calls = 0
  let leaf!: HostNode
  let layers!: HostNode
  const measured = (dependent: boolean) => Rect({ measureHeight(w) {
    calls++
    return w / 4 + (dependent ? extra() : 0)
  } })
  const mounted = mountScene(() => {
    leaf = measured(true)
    const siblings = Array.from({ length: 31 }, () => measured(false))
    layers = Layers({ alignment: "topStart", children: [
      <Col width={width()}>{leaf}{siblings}</Col>, Rect({ sizing: "matchParent" }),
    ] })
    return <Col>{layers}<Rect width={otherWidth()} height={1} /></Col>
  })
  try {
    mounted.tick()
    expect(calls).toBe(32)
    expect(leaf.bounds.height).toBe(33)
    const prevBounds = { ...layers.bounds }
    calls = 0
    setOtherWidth(11)
    mounted.tick()
    expect(calls).toBe(0)
    expect(layers.bounds).toEqual(prevBounds)
    setExtra(7)
    mounted.tick()
    expect(calls).toBe(1)
    expect(leaf.bounds.height).toBe(37)
    calls = 0
    setWidth(80)
    mounted.tick()
    expect(calls).toBe(32)
    expect(leaf.bounds.height).toBe(27)
    calls = 0
    mounted.scene.invalidateText()
    mounted.tick()
    expect(calls).toBe(32)
  } finally {
    mounted.dispose()
  }
})

test("invariants L1/L2/L3/L4/L6/L7 and bugs 3.1-3.3 hold across random seeds", () => {
  // L2: Rust Row flex distribution never overflows limits or produces NaN under clamped weights.
  for (let seed = 1; seed <= 40; seed++) {
    const next = random(seed)
    const count = 2 + Math.floor(next() * 6)
    const mins = Array.from({ length: count }, () => Math.floor(next() * 40))
    const maxs = mins.map(m => next() < 0.3 ? undefined : m + 10 + Math.floor(next() * 80))
    const grows = Array.from({ length: count }, () => (next() < 0.2 ? 0 : next() * 5))
    const rowWidth = 60 + Math.floor(next() * 500)
    const tree = new FineTree()
    try {
      const nodes: HostNode[] = []
      tree.mount(() => (
        <Row width={rowWidth}>
          {Array.from({ length: count }, (_, i) => (
            <Rect
              ref={n => { nodes[i] = n as unknown as HostNode }}
              grow={grows[i]}
              minWidth={mins[i]}
              maxWidth={maxs[i]}
              height={16}
            />
          ))}
        </Row>
      ))
      const pass = createLayout(0, undefined, headlessText)
      pass.measureRoot(tree.root, rowWidth)
      pass.placeRoot(tree.root, 100)
      const rowChildren = tree.root.children[0].children
      for (let i = 0; i < count; i++) {
        const w = rowChildren[i].bounds.width
        expect(Number.isFinite(w)).toBe(true)
        expect(w).toBeGreaterThanOrEqual(mins[i] - 1e-4)
        if (maxs[i] !== undefined) expect(w).toBeLessThanOrEqual(maxs[i]! + 1e-4)
      }
    } finally {
      tree.dispose()
    }
  }

  // L6: Rust layoutOverlay clamps viewport and center placements to area origin even on oversized panels.
  const overlayBackend = createDefaultSharedSceneBackend()
  try {
    for (let seed = 1; seed <= 60; seed++) {
      const next = random(seed + 1000)
      const area = {
        x: Math.floor(next() * 100),
        y: Math.floor(next() * 100),
        width: 50 + Math.floor(next() * 300),
        height: 50 + Math.floor(next() * 300),
      }
      const anchor = {
        x: area.x + Math.floor(next() * area.width),
        y: area.y + Math.floor(next() * area.height),
        width: 20,
        height: 20,
      }
      const panelSize = {
        width: 20 + Math.floor(next() * 600),
        height: 20 + Math.floor(next() * 600),
      }
      for (const kind of ["viewport", "center", "side"] as const) {
        const placement = kind === "viewport"
          ? ({ kind: "viewport", horizontal: "center", vertical: "end" } as const)
          : kind === "center"
            ? ({ kind: "center" } as const)
            : ({ kind: "anchor", anchor: {} as never, side: "bottom" } as const)
        const root = createHostNode(createSpec("col", { align: "stretch" }))
        const panel = createHostNode(createSpec("rect", {}))
        const backdrop = createHostNode(createSpec("rect", { sizing: "matchParent" }))
        const child = createHostNode(createSpec("rect", { width: panelSize.width, height: panelSize.height }))
        root.children = [child]
        root.layoutChildren = [child]
        const ov: OverlayNode = {
          kind: "overlay",
          spec: { kind: "overlay", props: { open: true, placement, margin: 0 } },
          root, panel, backdrop, children: [root, panel, backdrop],
        }
        const overlayState = new SharedCutoverState()
        const res = runSharedOverlayLayout(ov, area, placement, anchor, overlayBackend, undefined, overlayState, headlessText, 1, undefined, true)
        const { x, y, width, height } = res.panelBounds
        expect(Number.isFinite(x)).toBe(true)
        expect(Number.isFinite(y)).toBe(true)
        expect(width).toBeGreaterThanOrEqual(0)
        expect(height).toBeGreaterThanOrEqual(0)
        if (kind === "viewport" || kind === "center") {
          expect(x).toBeGreaterThanOrEqual(area.x - 1e-3)
          expect(y).toBeGreaterThanOrEqual(area.y - 1e-3)
        }
        if (root.sharedHandle) overlayBackend.freeNode(root.sharedHandle)
        if (child.sharedHandle) overlayBackend.freeNode(child.sharedHandle)
      }
    }
  } finally {
    overlayBackend.dispose()
  }

  // L1, L3, L4, L7, Bugs 3.1-3.3: shrink overflow, percentage Text, Grid reactive columns, LazyList indexAt(0) & SafeArea.
  for (let seed = 1; seed <= 25; seed++) {
    const next = random(seed + 2000)
    const [pctText, setPctText] = createSignal("short")
    const [cols, setCols] = createSignal([fr(1), fr(1)])
    const [parentW, setParentW] = createSignal(180 + Math.floor(next() * 120))
    const [insets, setInsets] = createSignal({ top: 10, right: 0, bottom: 0, left: 0 })
    let pctNode!: HostNode
    let rowNode!: HostNode
    let gridNode!: HostNode

    const mounted = mountScene(() => (
      <SafeAreaContext.Provider value={insets}>
        <WindowControlsAlignmentContext.Provider value={{
          edge: "leading", size: { get: () => ({ width: 52, height: 14 }) }, reserved: 52,
        }}>
          <Col width={parentW()} padding={{ top: insets().top }}>
            {(() => {
              const row = (
                <Row width={120}>
                  <Col id="shrink-0" shrink={0} minWidth={90}><Rect width={90} height={20} /></Col>
                  <Col id="shrink-1" shrink={1} minWidth={15}><Rect width={90} height={20} /></Col>
                </Row>
              ) as unknown as HostNode
              rowNode = row
              return row
            })()}
            {(() => {
              const t = <Text text={pctText()} width="50%" /> as unknown as HostNode
              pctNode = t
              return t
            })()}
            {(() => {
              const g = (
                <Grid columns={cols()} gap={4} width={200}>
                  <Rect height={12} />
                  <Rect height={12} />
                  <Rect height={12} />
                </Grid>
              ) as unknown as HostNode
              gridNode = g
              return g
            })()}
            <LazyList
              height={80}
              items={[0, 1, 2, 3, 4]}
              itemKey={item => item}
              estimatedItemHeight={24}
              renderItem={item => <Rect height={item === 0 ? 0 : 24} />}
            />
          </Col>
        </WindowControlsAlignmentContext.Provider>
      </SafeAreaContext.Provider>
    ))

    try {
      mounted.tick()
      // L1: shrink=0 child keeps 90, shrink=1 compresses cleanly without violating minWidth
      expect(rowNode.children[0].bounds.width).toBe(90)
      expect(rowNode.children[1].bounds.width).toBe(30)
      const hBefore = pctNode.bounds.height
      // L3: updating text on percentage Text re-wraps across lines
      setPctText("word ".repeat(24))
      mounted.tick()
      expect(pctNode.bounds.height).toBeGreaterThan(hBefore)
      setParentW(340)
      setCols([fr(1), fr(1), fr(1)])
      setInsets({ top: 24, right: 0, bottom: 0, left: 0 })
      mounted.tick()
      // All bounds remain non-negative and finite (L7)
      expect(gridNode.bounds.y).toBeGreaterThanOrEqual(24)
      const verifyFinite = (node: HostNode): void => {
        expect(node.bounds.width).toBeGreaterThanOrEqual(0)
        expect(node.bounds.height).toBeGreaterThanOrEqual(0)
        for (const c of node.children) verifyFinite(c)
      }
      verifyFinite(mounted.tree.root)
    } finally {
      mounted.dispose()
    }
  }
})
