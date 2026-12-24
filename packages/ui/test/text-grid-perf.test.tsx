import { recordText, mark } from "./glyph-fixture"
/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  Col, Grid, GridCell, Layers, Paragraph, Rect, Row, Text, createMemo, createSignal, rawColor, type Theme,
} from "../src"
import { FineTree, PointerSession, createLayout, createScene, readPointerState, type FrameStats, type HostNode, type RenderFrame } from "../src/host"
import { HeadlessInput } from "../../testing/src/input"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import { manualFrames, mountScene, random, tablePresenter } from "./harness"
import { testLight as lightTheme } from "./themes"

function digest(frame: RenderFrame): string {
  const hash = createHash("sha256")
  hash.update(JSON.stringify(frame.batches.map(batch => [
    batch.start, batch.count, batch.texture, batch.shader, batch.clip?.bounds, Boolean(batch.composition), batch.backdrop?.sigma,
  ])))
  const { order, instances, rects, anchors, uniforms } = frame.tables
  for (const table of [order, instances, rects, anchors, uniforms]) {
    table?.flush((data, offset, length) => { hash.update(new Uint8Array(data, offset, length)) }, true)
  }
  return hash.digest("hex")
}

test("Text maxLines stays on light kind='text', clips lines accurately, and validates bounds", () => {
  const clock = manualFrames()
  const frames: FrameStats[] = []
  const [maxLines, setMaxLines] = createSignal<number | undefined>(1)
  let root!: FineTree["root"]
  const tree = new FineTree()

  const scene = createScene({
    ...headlessResources(),
    viewTree: tree,
    text: headlessText,
    viewport: () => ({ width: 96, height: 120, scale: 1 }),
    requestFrame: clock.requestFrame,
    presenter: tablePresenter(),
    connectInput: interaction => new HeadlessInput(interaction, () => ({ width: 96, height: 120, scale: 1 }), headlessText, () => {}),
    theme: { get: () => lightTheme as Theme },
    onFrame: s => frames.push(s),
    onError: error => { throw error },
  })
  root = tree.root

  try {
    const view = () => (
      <Text
        text="Alpha Beta Gamma Delta Epsilon Zeta"
        lineHeight={14}
        maxLines={maxLines()}
      />
    )
    tree.mount(view, { get: () => lightTheme as Theme })
    clock.run(0)

    const textNode = root.children[0]
    expect(textNode.spec.kind).toBe("text")
    expect(textNode.textCache?.wrapped?.lines.length).toBe(1)
    expect(textNode.bounds.height).toBe(14)

    setMaxLines(2)
    clock.run(16)
    expect(textNode.textCache?.wrapped?.lines.length).toBe(2)
    expect(textNode.bounds.height).toBe(28)

    setMaxLines(undefined)
    clock.run(32)
    expect(textNode.textCache?.wrapped?.lines.length).toBeGreaterThan(2)

    expect(() => { setMaxLines(-2); clock.run(48) }).toThrow(RangeError)
    expect(() => tree.mount(() => <Text text="Invalid" maxLines={0} />, { get: () => lightTheme as Theme })).toThrow(RangeError)
  } finally {
    scene.dispose()
  }
})

test("A grid of plain, promoted and multi-run text reflows locally and paints the same bytes as full layout", () => {
  function mountGrid(forceFullLayout: boolean, canonicalLabels = false) {
    const clock = manualFrames()
    const tree = new FineTree()
    const [frame, setFrame] = createSignal(0)
    const digests: string[] = []
    const stats: FrameStats[] = []
    const resources = headlessResources()
    const columns = Array<number>(5).fill(48)
    const rows = Array<number>(6).fill(22)

    const view = () => (
      <Grid width="100%" height="100%" columns={columns} rows={rows} align="stretch" style={{ fill: "#ffffff" }}>
        {Array.from({ length: 30 }, (_, index) => {
          const val = createMemo(() => ((index * 7919 + frame() * 31) % 100_000) / 100)
          const tint = () => val() < 333 ? rawColor("#f6c9c4") : val() < 666 ? rawColor("#f4e8b8") : rawColor("#c6e9c8")
          const label = () => val().toFixed(2)
          const style = { lineHeight: 14, color: rawColor("#101010"), maxLines: 1 }
          const cell = () => {
            if (canonicalLabels && (index % 6 === 1 || index % 6 === 4)) return <Text {...style} text={label()} />
            switch (index % 6) {
              case 0: return <Text {...style} text={label()} />
              case 1: return <Text {...style} overflow="clip" text={label()} />
              case 2: return <Text {...style} align={frame() === 1 ? "center" : undefined} text={label()} />
              case 3: return <Text {...style} text={frame() === 1 ? "שלום" : label()} />
              case 4: return <Paragraph {...style} selectable={false} runs={[{ text: label() }]} />
              default: return <Paragraph {...style} runs={[{ text: label().slice(0, -2) }, { text: label().slice(-2), underline: true }]} />
            }
          }
          return <GridCell align="center" justify="center" style={{ fill: tint() }}>{cell()}</GridCell>
        })}
      </Grid>
    )

    const scene = createScene({
      ...resources,
      viewTree: tree,
      text: headlessText,
      viewport: () => ({ width: 240, height: 132, scale: 1 }),
      requestFrame: clock.requestFrame,
      presenter: tablePresenter(renderFrame => { digests.push(digest(renderFrame)) }, true),
      connectInput: interaction => new HeadlessInput(interaction, () => ({ width: 200, height: 80, scale: 1 }), headlessText, () => {}),
      theme: { get: () => lightTheme as Theme },
      onFrame: s => stats.push(s),
      onError: error => { throw error },
    })

    tree.mount(view, { get: () => lightTheme as Theme })
    return {
      step(n: number) {
        if (n > 0) setFrame(n)
        if (forceFullLayout && n > 0) {
          tree.invalidateLayout()
        }
        clock.run(n * 16)
        // Five multi-run cells, plus five centered and five bidi labels only on frame 1.
        expect(tree.sharedCutover?.main.paragraphCount).toBe(n === 1 ? 15 : 5)
      },
      digests,
      stats,
      dispose: () => scene.dispose(),
    }
  }

  const incremental = mountGrid(false)
  const full = mountGrid(true)
  const canonical = mountGrid(true, true)
  try {
    for (let f = 0; f < 10; f++) {
      incremental.step(f)
      full.step(f)
      canonical.step(f)
    }
    expect(incremental.digests).toEqual(full.digests)
    expect(incremental.digests).toEqual(canonical.digests)
    expect(new Set(incremental.digests).size).toBe(10)
    for (let f = 1; f < 10; f++) {
      expect(incremental.stats[f].layoutPasses).toBe(1)
      expect(full.stats[f].layoutPasses).toBe(1)
    }
  } finally {
    incremental.dispose()
    full.dispose()
    canonical.dispose()
  }
})

test("fixed tracks request assigned or capped widths while auto tracks read the natural width", () => {
  const proposals: (number | "natural")[] = []
  const text = {
    ...headlessText,
    prepareParagraph(...args: Parameters<typeof headlessText.prepareParagraph>) {
      const cache = headlessText.prepareParagraph(...args)
      const natural = cache.idealWidth
      return Object.defineProperties(cache, {
        idealWidth: { configurable: true, get() { proposals.push("natural"); return natural } },
        widthAtMost: { configurable: true, value(limit: number) { proposals.push(limit); return Math.min(limit, natural) } },
      })
    },
  }
  const layout = (factory: Parameters<FineTree["mount"]>[0]) => {
    proposals.length = 0
    const tree = new FineTree()
    try {
      tree.mount(factory, { get: () => lightTheme as Theme })
      const pass = createLayout(0, undefined, text)
      pass.measureRoot(tree.root, 200)
      pass.placeRoot(tree.root, 100)
    } finally { tree.dispose() }
  }
  const runs = [{ text: "a long text" }]
  layout(() => <Grid columns={[40, 40, 40]} gap={4}>
    <Paragraph runs={runs} />
    <GridCell><Paragraph runs={runs} /></GridCell>
    <GridCell padding={2} align="center"><Paragraph runs={runs} /></GridCell>
  </Grid>)
  expect(proposals).toEqual([36])
  layout(() => <Grid columns={["auto"]}><GridCell align="center"><Paragraph runs={runs} /></GridCell></Grid>)
  expect(proposals).toEqual(["natural"])
  layout(() => <Paragraph width={45} runs={runs} />)
  expect(proposals).toEqual([])
})

test("parent-visible sizes determine reflow across text, constraints and run boundaries", () => {
  function geometry(node: HostNode): unknown {
    return [node.bounds, node.idealWidth, node.measuredWidth, node.measuredHeight, node.paragraphInset,
      (node.textCache ?? node.paragraphCache)?.wrapped, node.layoutChildren.map(geometry)]
  }

  const labels = ["", "a", "ab", "A V", "one two three four", "中🙂文", "שָלוֹם", "long\nline", "e\u0301", "👩🏽‍💻"]
  for (const constraint of ["clamped", "assigned", "automatic", "percentage"] as const) {
    const [content, setContent] = createSignal("initial")
    const [split, setSplit] = createSignal(2)
    const [height, setHeight] = createSignal(12)
    const runs = () => [{ text: content().slice(0, split()) }, { text: content().slice(split()), underline: true }]
    const view = () => {
      switch (constraint) {
        case "clamped": return <Row>
          <Paragraph runs={runs()} width={48} minHeight={24} maxHeight={24} lineHeight={height()} />
          <Text text="sibling" />
        </Row>
        case "assigned": return <Layers width={80} height={36}>
          <Paragraph sizing="matchParent" measureInsetLeft={() => 8} lineHeight={height()} runs={runs()} />
        </Layers>
        case "automatic": return <Col><Paragraph width={32} lineHeight={height()} runs={runs()} /><Rect height={7} /></Col>
        case "percentage": return <Col><Layers>
          <Paragraph width={32} height="50%" lineHeight={height()} runs={runs()} />
        </Layers><Rect height={7} /></Col>
      }
    }
    const local = mountScene(view)
    const full = mountScene(view)
    const next = random(805)
    try {
      local.tick()
      full.tick()
      let fullPasses = 0
      for (let step = 0; step < 50; step++) {
        const label = labels[Math.floor(next() * labels.length)]
        setContent(label)
        setSplit(Math.floor(next() * (label.length + 1)))
        setHeight(step % 2 ? 13 : 16)
        full.tree.invalidateLayout()
        fullPasses += local.tick()!.layoutPasses
        full.tick()
        expect({ constraint, step, geometry: geometry(local.tree.root) })
          .toEqual({ constraint, step, geometry: geometry(full.tree.root) })
      }
      expect(fullPasses).toBeGreaterThan(0)
    } finally {
      local.dispose()
      full.dispose()
    }
  }
})

test("a wider intrinsic label can wrap at an earlier column proposal even when its previous proposals agreed", () => {
  const [label, setLabel] = createSignal("x")
  const app = mountScene(() => <Col align="start"><Rect width={128} height={10} />
    <Paragraph runs={[{ text: label() }]} lineHeight={12} />
  </Col>)
  try {
    app.tick()
    const column = app.tree.root.children[0]
    const measure = createLayout(0, app.tree.dirtyPaint, headlessText, app.tree.layoutValues, app.tree.layoutCache)
    expect(measure.measureRoot(column, 16).height).toBe(22)
    expect(measure.measureRoot(column, 96).height).toBe(22)
    setLabel("abcdefgh")
    expect(app.tick()?.layoutPasses).toBe(1)
    const fresh = createLayout(0, new Set(), headlessText)
    expect(fresh.measureRoot(column, 96).height).toBe(22)
    expect(fresh.measureRoot(column, 16).height).toBe(58)
  } finally {
    app.dispose()
  }
})

test("local paragraph reflow refreshes a document selection and moves inline link targets", () => {
  const [prefix, setPrefix] = createSignal("A")
  const opened: string[] = []
  const app = mountScene(() => <Col selectionScope>
    <Paragraph width={160} height={20} runs={[{ text: prefix() }, { text: "link", href: "test-link" }]}
      onLink={href => opened.push(href)} />
    <Paragraph runs={[{ text: "tail" }]} />
  </Col>)
  try {
    app.tick()
    app.input.click({ x: 12, y: 10 })
    expect(opened).toEqual(["test-link"])
    app.input.pressKey("a", { metaKey: true })
    expect(app.input.focus.copyText()).toBe("Alink\n\ntail")
    setPrefix("expanded")
    expect(app.tick()?.layoutPasses).toBe(1)
    expect(app.input.focus.copyText()).toBeUndefined()
    app.input.click({ x: 12, y: 10 })
    expect(opened).toHaveLength(1)
    app.input.click({ x: 68, y: 10 })
    expect(opened).toEqual(["test-link", "test-link"])
  } finally {
    app.dispose()
  }
})

test("a stationary pointer follows link geometry and paint-only link changes", () => {
  const [prefix, setPrefix] = createSignal("A")
  const [first, setFirst] = createSignal(false)
  const viewport = () => ({ width: 160, height: 40, scale: 1 })
  const clock = manualFrames()
  const cursors: (string | undefined)[] = []
  let pointer!: PointerSession
  const scene = createScene({
    ...headlessResources(), viewport, text: headlessText, requestFrame: clock.requestFrame, presenter: tablePresenter(),
    connectInput(interaction) {
      const input = new HeadlessInput(interaction, viewport, headlessText, () => {})
      pointer = new PointerSession(interaction, { contains: () => true, setCursor: cursor => cursors.push(cursor) })
      return { pointer, focus: input.focus, viewHost: input.viewHost.bind(input), openLink: input.openLink }
    },
    onError: error => { throw error },
  })
  try {
    scene.update(() => <Paragraph width={160} height={20}
      runs={[{ text: prefix(), href: first() ? "prefix" : undefined }, { text: "link", href: first() ? undefined : "link" }]} />)
    clock.run(0)
    pointer.move({ pointerId: 1, point: { x: 12, y: 10 }, state: readPointerState({}) })
    setPrefix("expanded")
    clock.run(16)
    setFirst(true)
    clock.run(32)
    expect(cursors).toEqual(["pointer", "text", "pointer"])
  } finally {
    scene.dispose()
  }
})

test("Paragraph emits one command batch per dirty visible line", () => {
  const clock = manualFrames()
  const labels: string[] = []
  const [label, setLabel] = createSignal("Hello")

  const scene = createScene({
    text: headlessText,
    imageTextures: { image: () => "loading", svg: () => "loading", prune() {}, dispose() {} },
    lineTextures: {
      ...recordText(() => ({ id: 1, references: 1, x: 0, width: 40, height: 16 })),
      emitParagraph(target, line, fragments, x) {
        labels.push(fragments.map(f => f.text).join(""))
        mark(target, { id: 1, references: 1, x: 0, width: 40, height: 16 }, x, line.y)
      },
      prune() {},
      dispose() {},
    },
    viewport: () => ({ width: 200, height: 80, scale: 1 }),
    requestFrame: clock.requestFrame,
    presenter: tablePresenter(),
    connectInput: interaction => new HeadlessInput(interaction, () => ({ width: 200, height: 80, scale: 1 }), headlessText, () => {}),
    theme: { get: () => lightTheme as Theme },
    onError: error => { throw error },
  })

  try {
    scene.update(() => (
      <Paragraph runs={[{ text: label() }]} />
    ))
    clock.run(0)
    setLabel("World")
    clock.run(16)
    expect(labels).toEqual(["Hello", "World"])
  } finally {
    scene.dispose()
  }
})

test("Grid with auto columns falls back to full layout when a single-line Text changes intrinsic width", () => {
  const [label, setLabel] = createSignal("A")
  const view = () => (
    <Grid width={300} columns={["auto", 100]}>
      <GridCell align="start">
        <Text text={label()} lineHeight={14} maxLines={1} />
      </GridCell>
      <GridCell>
        <Rect width={100} height={14} />
      </GridCell>
    </Grid>
  )
  const local = mountScene(view)
  const full = mountScene(view)
  try {
    local.tick()
    full.tick()
    for (const next of ["Longer Label", "X", "Medium Text", "A"]) {
      setLabel(next)
      full.tree.invalidateLayout()
      const stats = local.tick()!
      full.tick()
      expect(stats.layoutPasses).toBe(1)
      const localGrid = local.tree.root.children[0]
      const fullGrid = full.tree.root.children[0]
      expect(localGrid.children.map(c => c.bounds)).toEqual(fullGrid.children.map(c => c.bounds))
      expect(localGrid.children[0].children[0].bounds).toEqual(fullGrid.children[0].children[0].bounds)
    }
  } finally {
    local.dispose()
    full.dispose()
  }
})

test("Fixed-width Col propagates width limit to Paragraphs without truncating growing columns", () => {
  const longText = "Long headline that exceeds 200px easily across a fixed column"
  const [narrow, setNarrow] = createSignal(true)

  // 1. Fixed-width Col clamps paragraph idealWidth to column inner width while preserving exact bounds.
  const fixedCol = mountScene(() => (
    <Col width={narrow() ? 120 : 180} align="start">
      <Paragraph runs={[{ text: `${longText}\nSecond line\nThird line` }]} whiteSpace="pre-wrap" maxLines={1} lineHeight={14} />
    </Col>
  ), { width: 400, height: 200 })
  // 2. Growing Col (no fixed width) inside a wider Row keeps full paragraph natural width.
  const flexCol = mountScene(() => (
    <Row width={400}>
      <Col grow={1} align="start">
        <Paragraph runs={[{ text: "Wide content stretching past 100px" }]} lineHeight={14} />
      </Col>
    </Row>
  ), { width: 400, height: 200 })
  try {
    fixedCol.tick()
    const col1 = fixedCol.tree.root.children[0]
    const p1 = col1.children[0]
    expect(p1.bounds.width).toBe(120)
    expect(p1.idealWidth).toBe(120)
    setNarrow(false)
    fixedCol.tick()
    expect(p1.bounds.width).toBe(180)
    expect(p1.idealWidth).toBe(180)

    flexCol.tick()
    const row = flexCol.tree.root.children[0]
    const grownCol = row.children[0]
    const p2 = grownCol.children[0]
    expect(grownCol.bounds.width).toBe(400)
    expect(p2.bounds.width).toBeGreaterThan(100)
    expect(p2.idealWidth).toBeGreaterThan(100)
  } finally {
    fixedCol.dispose()
    flexCol.dispose()
  }
})
