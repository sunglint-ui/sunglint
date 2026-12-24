import { RunTrace, type Trace } from "../glyph-fixture"
import { expect, test } from "bun:test"
import { createTestWasmWebText, type CanvasMeasureContext } from "../wasm-text-helper"
import { FineTree, createLayout, createScene, type HostNode, type LineTextures } from "../../src/host"
import { Paragraph, Text, createSignal } from "../../src"
import { fallbackTheme } from "../../src/render/theme"
import { instantiateTemplate, setHostProp } from "../../src/runtime/host-props"
import { compileSubtreeTemplate } from "../../src/runtime/soa-store"
import { createHostNode } from "../../src/runtime/tree-nodes"
import { createSpec } from "../../src/runtime/views"
import { LineExtents } from "../../src/text/metrics"
import { HeadlessInput } from "../../../testing/src/input"
import { manualFrames, mountScene, noResources } from "../harness"
import { modelCheck } from "./model-checker"

const font = "24px sans-serif"
const label = "Hello"
const inputs = [
  { text: label }, { text: "שלום" }, { runs: [{ text: label }] }, { runs: [{ text: label, href: "/link" }] },
] as const
const declarations = ["text", "paragraph"] as const
type Declaration = typeof declarations[number]
const features = { align: "center", selectable: true, direction: "rtl", underline: true, overflow: "ellipsis" } as const
const baseValues = { align: "start", selectable: false, direction: "auto", underline: false, overflow: "clip" } as const
const fields = Object.keys(features) as (keyof typeof features)[]
const underlineBit = 1 << fields.indexOf("underline")
const selectionBit = 1 << fields.indexOf("selectable")
type State = { input: number; mask: number; suppressLink: boolean }
type Event = { input: number } | { field: number; set: "override" | "base" | "omit" }
const initial = { input: 0, mask: 0, suppressLink: false }

function feature(kind: Declaration, key: keyof typeof features, override: boolean) {
  if (key === "selectable") return override !== (kind === "paragraph")
  return override ? features[key] : baseValues[key]
}

function seed(kind: Declaration, { input, mask, suppressLink }: State) {
  const props: Record<string, unknown> = { ...inputs[input] }
  fields.forEach((key, index) => { if (mask & (1 << index)) props[key] = feature(kind, key, true) })
  if (suppressLink) props.underline = false
  return createHostNode(createSpec(kind, props))
}

function write(node: HostNode, event: Event, tree: FineTree, declaration: Declaration = "text") {
  if ("input" in event) {
    const source = inputs[event.input]
    if ("text" in source) setHostProp(node, "children", source.text, tree)
    else setHostProp(node, "runs", source.runs, tree)
  } else {
    const key = fields[event.field]
    const value = event.set === "omit" ? undefined : feature(declaration, key, event.set === "override")
    setHostProp(node, key, value, tree)
  }
}

function observe({ spec }: HostNode) {
  if (spec.kind !== "text" && spec.kind !== "paragraph") throw new Error("Expected a text host")
  return {
    kind: spec.kind, declaration: spec.declaration, source: spec.textSource,
    runs: spec.kind === "text" ? [{ text: spec.props.text }] : spec.props.runs,
    selectable: spec.kind === "paragraph" && spec.props.selectable !== false,
    fields: fields.map(key => spec.props[key]),
    underline: spec.props.underline,
  }
}

test("exhaustive BFS projects both text declarations from content and effective features, including reversals", () => {
  const events: Event[] = [
    ...inputs.map((_, input) => ({ input })),
    ...fields.flatMap((_, field) => (["override", "base", "omit"] as const).map(set => ({ field, set }))),
  ]
  const step = (from: State, event: Event) => {
    const state = "input" in event ? { ...from, input: event.input } :
      { ...from, mask: event.set === "override" ? from.mask | (1 << event.field) : from.mask & ~(1 << event.field),
        suppressLink: fields[event.field] === "underline" ? event.set === "base" : from.suppressLink }
    const tree = new FineTree()
    const hosts = declarations.map(declaration => {
      const node = seed(declaration, from)
      write(node, event, tree, declaration)
      return observe(node)
    })
    tree.dispose()
    return { state, hosts }
  }
  const stats = modelCheck<State, Event, ReturnType<typeof step>>({
    name: "TextProjection", initial, events: () => events, step,
    transitionInvariants: [
      {
        name: "compact-iff-no-fragment-requirement",
        check: (_, __, { state, hosts }) => hosts.every(({ kind, selectable }) =>
          (kind === "text") === ((state.input === 0 || state.input === 2) && !(state.mask & ~selectionBit) && !selectable)),
        fault: (_, __, r) => r.state.input === 2 && !r.state.mask ?
          { ...r, hosts: [{ ...r.hosts[0], kind: "paragraph" }, r.hosts[1]] } : undefined,
      }, {
        name: "content-replaces-the-whole-source",
        check(_, __, { state, hosts }) {
          const input = inputs[state.input]
          return hosts.every(({ runs, source }) => source === ("text" in input ? input.text : input.runs) &&
            JSON.stringify(runs) === JSON.stringify("text" in input ? [input] : input.runs))
        },
        fault: (s, _, r) => s.input === 3 && !r.state.input ?
          { ...r, hosts: [{ ...r.hosts[0], runs: inputs[3].runs }, r.hosts[1]] } : undefined,
      }, {
        name: "explicit-underline-survives-a-future-link",
        check: (_, __, { state, hosts }) => hosts.every(({ underline }) =>
          underline === (state.suppressLink ? false : state.mask & underlineBit ? true : undefined)),
        fault: (_, __, r) => r.state.suppressLink && r.state.input === 3 ?
          { ...r, hosts: [{ ...r.hosts[0], underline: undefined }, r.hosts[1]] } : undefined,
      }, {
        name: "declaration-owns-selection-default",
        check: (_, __, { state, hosts }) => hosts.every(({ declaration, selectable }, i) =>
          declaration === declarations[i] && selectable === (Boolean(state.mask & selectionBit) !== (i === 1))),
        fault: (s, _, r) => r.state.input === 3 && s.mask & selectionBit && !(r.state.mask & selectionBit) ?
          { ...r, hosts: [r.hosts[0], { ...r.hosts[1], selectable: false }] } : undefined,
      },
    ],
  }, (trace, { state }) => {
    for (const kind of declarations) {
      const node = seed(kind, initial)
      const tree = new FineTree()
      for (const event of trace) write(node, event, tree, kind)
      expect(observe(node)).toEqual(observe(seed(kind, state)))
      tree.dispose()
    }
  })
  expect(stats.states).toBe(inputs.length * 3 * 2 ** (fields.length - 1))
  expect(stats.transitions).toBe(stats.states * events.length)
})

test("removing the last paragraph feature restores the current source and its selection default", () => {
  const tree = new FineTree()
  try {
    for (const [key, value] of Object.entries({
      ...features, whiteSpace: "pre-wrap", letterSpacing: "0.3em",
      tabularNums: true, textTransform: "lowercase", strikethrough: true,
    })) {
      for (const kind of ["text", "paragraph"] as const) for (let input = 0; input < inputs.length; input++) {
        const node = seed(kind, { ...initial, input: 3 })
        setHostProp(node, key, value, tree)
        write(node, { input }, tree)
        expect(node.spec.kind).toBe("paragraph")
        setHostProp(node, key, undefined, tree)
        expect(observe(node)).toEqual(observe(seed(kind, { ...initial, input })))
      }
    }
  } finally { tree.dispose() }
})

test("equivalent spellings preserve layout and paint, including the original run on promotion", () => {
  const emptyEffects = { ...baseValues, whiteSpace: "normal", tabularNums: false, strikethrough: false,
    textTransform: "none", letterSpacing: "0.00em", maxLines: Infinity, lineHeight: 20 }
  const runs = [{ text: label, underline: false }]
  for (const kind of declarations) {
    const tree = new FineTree()
    try {
      const node = createHostNode(createSpec(kind, { text: label, selectable: false }))
      const explicit = createSpec(kind, { runs, ...emptyEffects })
      expect(explicit.kind).toBe("text")
      for (const [key, value] of Object.entries(emptyEffects)) setHostProp(node, key, value, tree)
      setHostProp(node, "children", ["He", () => "llo"], tree)
      setHostProp(node, "runs", runs, tree)
      setHostProp(node, "underline", true, tree)
      setHostProp(node, "align", "left", tree)
      setHostProp(node, "direction", "ltr", tree)
      expect(node.spec.kind).toBe("text")
      expect(tree.dirtyPaint.has(node)).toBe(false)
      setHostProp(node, "selectable", true, tree)
      expect(node.spec.kind === "paragraph" && node.spec.props.runs).toBe(runs)
      setHostProp(node, "selectable", false, tree)
      setHostProp(node, "runs", undefined, tree)
      expect(observe(node).runs).toEqual([{ text: "" }])
      expect(node.spec.kind).toBe("paragraph") // Removing the run exposes the host underline.
      setHostProp(node, "underline", undefined, tree)
      expect(node.spec.kind).toBe("text")
      setHostProp(node, "text", "שלום", tree)
      expect(node.spec.props).toMatchObject({ direction: "ltr", align: "left", runs: [{ text: "שלום" }] })
    } finally { tree.dispose() }
  }
})

test("a template's first mutation preserves declaration and source independently in each instance", () => {
  for (const kind of declarations) for (const input of [0, 2]) {
    const props = { ...inputs[input], selectable: false, align: "center" }
    const template = compileSubtreeTemplate([{ kind, parentIndex: -1, props }], [0])
    const tree = new FineTree()
    try {
      tree.mount(() => [instantiateTemplate(template)[0], instantiateTemplate(template)[0]])
      const [edited, other] = tree.root.children
      expect(edited.spec).toBe(other.spec)
      const before = observe(other)
      setHostProp(edited, "align", undefined, tree)
      expect(edited.spec.kind).toBe("text")
      setHostProp(edited, "selectable", undefined, tree)
      expect(observe(edited)).toEqual(observe(seed(kind, { ...initial, input })))
      expect(observe(other)).toEqual(before)
    } finally { tree.dispose() }
  }
})

test("line callbacks acquire and retire the paragraph view and its measurement subscription", () => {
  const [left, setLeft] = createSignal(5)
  const scene = mountScene(() => Paragraph({ text: label, selectable: false, width: 100 }))
  try {
    scene.tick()
    const node = scene.tree.root.children[0]
    const handle = node.sharedHandle
    const update = (key: string, value: unknown) => {
      setHostProp(node, key, value, scene.tree)
      scene.tick()
      expect(node.sharedHandle).toBe(handle)
    }
    expect(node.spec.kind).toBe("text")
    update("measureInsetLeft", left)
    expect(node.paragraphInset?.left).toBe(5)
    setLeft(9)
    scene.tick()
    expect(node.paragraphInset?.left).toBe(9)
    update("measureInsetLeft", undefined)
    expect(node.paragraphInset).toBeUndefined()
    expect(node.measureWidthObservation).toBeUndefined()
    expect(node.spec.kind).toBe("text")
    setLeft(12)
    expect(scene.hasPendingFrame).toBe(false)
    let calls = 0
    update("drawBackground", () => { calls++ })
    expect(calls).toBeGreaterThan(0)
    expect(node.spec.kind).toBe("paragraph")
    update("drawBackground", undefined)
    expect(node.spec.kind).toBe("text")
    expect(scene.tree.sharedCutover?.directExternalDraws.has(handle!)).toBe(false)
    expect(scene.tree.sharedCutover?.main.paragraphCount).toBe(0)
  } finally { scene.dispose() }
})

test("a line is the least box containing every run with equal leading above and below", () => {
  const run = (above: number, below: number, inkAbove: number, inkBelow: number) => ({
    width: 1, fontBoundingBoxAscent: above, fontBoundingBoxDescent: below,
    actualBoundingBoxAscent: inkAbove, actualBoundingBoxDescent: inkBelow,
    actualBoundingBoxLeft: 0, actualBoundingBoxRight: 1,
  })
  const base = run(10, 3, 8, 2)
  const runs = [base, run(19, 1, 12, 1), run(8, 9, 4, 5), run(9, 2, 18, 12), run(7, 2, 23, -1)]
  for (const a of runs) for (const b of runs) for (const minimum of [0, 13, 24, 35.5, 50]) {
    const font = LineExtents.font(base)
    const extents = font.withRun(a).withRun(b)
    const separate = font.withRun(b).union(font.withRun(a))
    expect(separate).toEqual(extents)
    expect(separate.union(separate)).toBe(separate)
    const { y, height, baseline } = extents.box(7.25, minimum)
    const above = Math.max(...[base, a, b].flatMap(m => [m.fontBoundingBoxAscent, m.actualBoundingBoxAscent]))
    const below = Math.max(...[base, a, b].flatMap(m => [m.fontBoundingBoxDescent, m.actualBoundingBoxDescent]))
    expect(y).toBe(7.25)
    expect(height).toBeGreaterThanOrEqual(minimum)
    expect(baseline).toBeGreaterThanOrEqual(above)
    expect(height - baseline).toBeGreaterThanOrEqual(below)
    expect(baseline - above).toBe(height - baseline - below)
    expect(height === minimum || baseline === above).toBe(true)
  }
})

test("alignment round trips and bidi edits agree with cold layout, including the font's minimum line box", () => {
  const context: CanvasMeasureContext = {
    font, direction: "ltr", textAlign: "left", textBaseline: "alphabetic",
    measureText(text) {
      const width = text.length * 10
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: 16,
        actualBoundingBoxDescent: 3, fontBoundingBoxAscent: 22, fontBoundingBoxDescent: 6.25 }
    },
  }
  const runtime = globalThis as { OffscreenCanvas?: unknown }
  const original = runtime.OffscreenCanvas
  runtime.OffscreenCanvas = class { getContext() { return { ...context } } }
  const engine = createTestWasmWebText(() => context)
  const [align, setAlign] = createSignal<"center" | undefined>(undefined)
  const [value, setValue] = createSignal(label)
  const tree = new FineTree()
  try {
    tree.mount(() => Text({ font, get align() { return align() }, get children() { return value() } }), { get: () => fallbackTheme })
    const node = tree.root.children[0]
    function read() {
      const layout = createLayout(0, tree.dirtyPaint, engine)
      layout.measureRoot(tree.root, 200)
      layout.placeRoot(tree.root, 100)
      expect(Boolean(node.textCache)).toBe(node.spec.kind === "text")
      expect(Boolean(node.paragraphCache)).toBe(node.spec.kind === "paragraph")
      return { kind: node.spec.kind, height: node.bounds.height, width: node.idealWidth }
    }
    const cold = read()
    setAlign("center")
    const aligned = read()
    setAlign(undefined)
    expect(read()).toEqual(cold)
    setValue("שלום")
    expect(read().kind).toBe("paragraph")
    setValue(label)
    expect(read()).toEqual(cold)
    expect(cold).toEqual({ kind: "text", width: 50, height: 28.25 })
    expect(aligned).toEqual({ ...cold, kind: "paragraph" })
  } finally {
    tree.dispose()
    engine.clearCache()
    runtime.OffscreenCanvas = original
  }
})

test("recording follows variable row offsets and shares identical rasters across a route change", () => {
  const measured: string[] = []
  const context: CanvasMeasureContext = {
    font, direction: "ltr", textAlign: "left", textBaseline: "alphabetic",
    measureText(text) {
      measured.push(text.trim())
      const width = text.length * 10
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: text.trimEnd().length * 10,
        fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 3,
        actualBoundingBoxAscent: text.includes("A") ? 31 : 8, actualBoundingBoxDescent: text.includes("B") ? 11 : 2 }
    },
  }
  const text = createTestWasmWebText(() => context, undefined, () => "de-DE")
  const uploads: Trace[] = []
  const attempts: unknown[] = []
  const lines = new class extends RunTrace {
    override emitTextLine(...args: Parameters<LineTextures["emitTextLine"]>) {
      const [, value, , , , y, height, , , box] = args
      attempts.push([value.trim(), y, height, box?.baseline])
      super.emitTextLine(...args)
    }
  }({ observe: line => uploads.push(line), release() {},
    measure() { throw new Error("The layout has already supplied the ink bounds") },
  })
  const clock = manualFrames()
  const viewport = () => ({ width: 30, height: 200, scale: 1 })
  const scene = createScene({
    ...noResources, text, lineTextures: lines, viewport, requestFrame: clock.requestFrame,
    connectInput: host => new HeadlessInput(host, viewport, text, () => {}),
    onError(error) { throw error },
  })
  const [align, setAlign] = createSignal<"center" | undefined>(undefined)
  try {
    scene.update(() => Text({ text: "A A B B C C D D", maxLines: 3, font, get align() { return align() } }))
    clock.run(0)
    const expected = [["A A", 0, 34, 31], ["B B", 34, 21, 10], ["C C", 55, 20, 13.5]]
    expect(attempts).toEqual(expected)
    expect(measured).not.toContain("D D")
    expect(uploads.map(line => [line.height, line.baseline])).toEqual([[34, 31], [21, 10], [20, 13.5]])
    setAlign("center")
    clock.run(16)
    setAlign(undefined)
    clock.run(32)
    expect(attempts).toEqual([...expected, ...expected])
    expect(uploads).toHaveLength(3)
  } finally {
    scene.dispose()
    text.clearCache()
  }
})
