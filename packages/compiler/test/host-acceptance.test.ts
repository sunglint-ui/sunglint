import { expect, test } from "bun:test"
import * as ui from "@sunglint/ui"
import * as compilerRuntime from "@sunglint/ui/compiler-runtime"
import { createComponent, FineTree } from "@sunglint/ui/host"
import { hostPrimitives } from "@sunglint/ui/internal/host-primitives"
import { mountScene } from "../../ui/test/harness"
import { testLight } from "../../ui/test/themes"
import { compileLiveTsx } from "../src/browser"

function compileView(source: string, runtimeModule = "@sunglint/ui", bindings: Record<string, unknown> = ui) {
  const helperModule = "@sunglint/ui/compiler-runtime"
  const compiled = compileLiveTsx(source, { filename: "acceptance.tsx", runtimeModule, helperModule })
  if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join("\n"))
  const result = compiled.evaluate(id => id === runtimeModule ? bindings : id === helperModule ? compilerRuntime : undefined)
  if (!result.ok) throw new Error(result.diagnostic.message)
  if (!result.component) throw new Error("Expected a view")
  return result.component as (props: Record<string, unknown>) => ui.Child
}

test("compiled Store field selections invalidate only bindings that read the changed field", () => {
  const View = compileView(`
    import { Rect, useStore as pick } from "@sunglint/ui"
    export default function View(p) {
      const width = pick(p.store, state => state.width)
      const height = pick(p.store, function (state) { return state["height"] })
      p.watch(width, height)
      return <Rect width={width()} height={height()} />
    }
  `)
  const store = ui.createStore({ width: 20, height: 30, tick: 0 })
  const reads = [0, 0]
  const tree = new FineTree()
  try {
    tree.mount(() => createComponent(View, {
      store, watch(...fields: (() => number)[]) {
        fields.forEach((field, i) => ui.onCleanup(ui.observe(() => { field(); reads[i]++ })))
      },
    }))
    expect(reads).toEqual([1, 1])
    store.setState({ tick: 2 })
    expect(reads).toEqual([1, 1])
    store.setState({ width: 45 })
    expect(reads[1]).toBe(1)
    expect(tree.root.layoutChildren[0].spec.props).toMatchObject({ width: 45, height: 30 })
  } finally { tree.dispose() }
})

test("every host import and its public component mount the same kind and follow prop updates", () => {
  const names = Object.keys(hostPrimitives)
  const aliases = names.map(name => `${name} as Host${name}`)
  const pairs = names.map(name => `<Host${name} {...p.${name}} id={p.id()} /><UI.${name} {...p.${name}} id={p.id()} />`)
  const View = compileView(`
    import * as UI from "@sunglint/ui"
    import { ${aliases.join(", ")} } from "@sunglint/ui"
    export default function View(p) { return <>${pairs.join("\n")}</> }
  `)
  const [id, setId] = ui.createSignal("initial")
  const tree = new FineTree()
  try {
    tree.mount(() => createComponent(View, {
      id,
      Text: { text: "plain" },
      Paragraph: { runs: [{ text: "rich" }] },
      Layout: { layout: ui.defineLayoutProtocol({ measure: () => ({ height: 10, place() {} }) }) },
    }))
    const kinds = Object.values(hostPrimitives).flatMap(kind => [kind, kind])
    const initial = tree.root.layoutChildren.slice()
    expect(initial.map(node => node.spec.kind)).toEqual(kinds)
    for (const value of ["initial", "updated"]) {
      setId(value)
      expect(tree.root.layoutChildren.map(node => node.spec.props.id)).toEqual(kinds.map(() => value))
      expect(tree.root.layoutChildren.every((node, i) => node === initial[i])).toBe(true)
    }
  } finally { tree.dispose() }
})

test("runtime exports named after Object prototype properties still call their components", () => {
  const names = Object.getOwnPropertyNames(Object.prototype).filter(name => !Object.hasOwn(hostPrimitives, name))
  const bindings = Object.fromEntries(names.map(name => [name, () => ui.Text({ text: name })]))
  const imports = names.map((name, i) => `${name} as Widget${i}`)
  const children = names.map((_, i) => `<Widget${i} />`)
  const View = compileView(`
    import { ${imports.join(", ")} } from "custom-ui"
    export default function View() { return <>${children.join("")}</> }
  `, "custom-ui", bindings)
  const tree = new FineTree()
  try {
    tree.mount(() => createComponent(View, {}))
    expect(tree.root.children.map(({ spec }) => spec.kind === "text" && spec.props.text)).toEqual(names)
  } finally { tree.dispose() }
})

test.each([32, 4096])("compiled updates and prepends preserve setup and visible row identity with %i items", size => {
  const View = compileView(`
    import { Col, Rect, LazyList as Rows, onCleanup } from "@sunglint/ui"
    export default function View(p) {
      p.setup()
      onCleanup(p.cleanup)
      return <Col>
        <Rect {...p.options()} width={40} height={10} />
        <Rect width={10} height={10} style={{ fill: p.fill() }} />
        <Rows height={55} grow={0} controller={p.controller} items={p.items()} itemKey={id => id}
          overscan={0} estimatedItemHeight={20} renderItem={(id, index) => {
            p.mountRow(id)
            onCleanup(() => p.releaseRow(id))
            return <Rect id={id} width={10 + index()} height={20} />
          }} />
      </Col>
    }
  `)
  const [items, setItems] = ui.createSignal(Array.from({ length: size }, (_, i) => i + 1))
  const [expanded, setExpanded] = ui.createSignal(false)
  const [fill, setFill] = ui.createSignal(ui.rawColor("#112233"))
  const controller = ui.createScrollController()
  const mounts: number[] = [], releases: number[] = []
  let setups = 0, cleanups = 0, snapshots = 0, paintReads = 0
  const scene = mountScene(() => createComponent(View, {
    controller, items,
    setup() { setups++ },
    cleanup() { cleanups++ },
    mountRow(id: number) { mounts.push(id) },
    releaseRow(id: number) { releases.push(id) },
    options() {
      snapshots++
      return { ...(expanded() ? { minWidth: 20 } : { id: "compact" }), get width() { throw new Error("masked width") } }
    },
    fill() { paintReads++; return fill() },
  }))
  try {
    scene.tick()
    const [box, paint, list] = scene.tree.root.layoutChildren[0].layoutChildren
    const [first, second] = list.layoutChildren
    expect(mounts).toEqual([1, 2, 3])
    expect(box.spec.props).toMatchObject({ id: "compact", width: 40 })
    expect([setups, cleanups, snapshots, paintReads]).toEqual([1, 0, 1, 1])

    setFill(ui.rawColor("#445566"))
    expect(scene.tick()?.layoutPasses).toBe(0)
    expect(paint.spec.props).toMatchObject({ style: { fill: fill() } })
    expect([snapshots, paintReads]).toEqual([1, 2])

    setExpanded(true)
    scene.tick()
    expect(box.spec.props.id).toBeUndefined()
    expect(box.spec.props).toMatchObject({ width: 40, minWidth: 20 })
    expect([snapshots, paintReads]).toEqual([2, 2])

    setItems([0, ...items()])
    controller.scrollToStart()
    scene.tick()
    const top = list.layoutChildren[0].bounds.y
    expect(list.layoutChildren.map(node => [node.spec.props.id, node.spec.props.width, node.bounds.y - top]))
      .toEqual([[0, 10, 0], [1, 11, 20], [2, 12, 40]])
    expect(list.layoutChildren[1]).toBe(first)
    expect(list.layoutChildren[2]).toBe(second)
    expect(mounts).toEqual([1, 2, 3, 0])
    expect(releases).toEqual([3])
    expect([setups, cleanups, snapshots, paintReads]).toEqual([1, 0, 2, 2])
  } finally { scene.dispose() }

  setExpanded(false)
  setFill(ui.rawColor("#112233"))
  setItems([])
  expect([setups, cleanups, snapshots, paintReads]).toEqual([1, 1, 2, 2])
  expect(releases.toSorted()).toEqual(mounts.toSorted())
})

test("text bodies, direct host calls and explicit text agree over updates without child slots", () => {
  const View = compileView(`
    import { Col, Paragraph, Text } from "@sunglint/ui"
    const Forward = Text
    export default function View(p) {
      p.setup()
      return <Col>
        <Text>{p.value()}</Text><Text text={p.expected()} />
        <Paragraph children={p.value()} /><Paragraph text={p.expected()} />
        <Forward>Sum &amp; total: {p.value()}.</Forward>
        <Text>
          Sum &amp; total: {p.value()}{/* formatting */}.
        </Text>
      </Col>
    }`)
  const [value, set] = ui.createSignal<ui.TextChildren>("first")
  const [expected, setExpected] = ui.createSignal("first")
  let setups = 0
  const tree = new FineTree()
  try {
    tree.mount(() => [createComponent(View, { value, expected, setup: () => setups++ }),
      ui.Text({ get children() { return value() } }), ui.Paragraph({ get children() { return value() } })])
    const [col, direct, paragraph] = tree.root.layoutChildren
    const initial = col.layoutChildren.slice()
    const sample: [ui.TextChildren, string][] = [
      ["a", "a"], [0, "0"], [false, ""], [null, ""], [["x", [12, true, null], "y"], "x12y"],
      ["עברית", "עברית"], [undefined, ""], ["a\nb", "a\nb"], [-2.5, "-2.5"], ["🙂", "🙂"],
    ]
    for (const [next, text] of sample) {
      ui.batch(() => { set(next); setExpected(text) })
      const [label, explicit, body, prop, forwarded, mixed] = col.layoutChildren
      expect(col.layoutChildren.every((host, i) => host === initial[i])).toBe(true)
      expect(label.spec).toEqual(explicit.spec)
      expect(body.spec).toEqual(prop.spec)
      expect(direct.spec).toEqual(label.spec)
      expect(paragraph.spec).toEqual(body.spec)
      for (const host of [forwarded, mixed]) {
        const actual = host.spec.kind === "text" ? host.spec.props.text :
          host.spec.kind === "paragraph" ? host.spec.props.runs.map(run => run.text).join("") : undefined
        expect(actual).toBe("Sum & total: " + text + ".")
      }
      expect([...initial, direct, paragraph].every(host => host.children.length === 0)).toBe(true)
    }
    expect(setups).toBe(1)
  } finally { tree.dispose() }
})

test("compiled text, single runs and nested Text share layout and selection through edits", () => {
  const View = compileView(`
    import { Col, Paragraph, Text } from "@sunglint/ui"
    export default p => <Col>
      <Text width={64} selectable={p.select()}>{p.value()}</Text>
      <Text width={64} selectable={p.select()} runs={[{ text: p.value() }]} />
      <Paragraph width={64} selectable={p.select()} overflow="clip" text={p.value()} />
      <Paragraph width={64} selectable={p.select()} align="start"><Text>{p.value()}</Text></Paragraph>
    </Col>`)
  const [value, setValue] = ui.createSignal("hello")
  const [select, setSelect] = ui.createSignal<boolean | undefined>(false)
  const scene = mountScene(() => createComponent(View, { value, select }))
  try {
    const col = scene.tree.root.layoutChildren[0]
    const nodes = col.layoutChildren.slice()
    expect(nodes).toHaveLength(4)
    for (const [text, selected] of [
      ["hello", false], ["long phrase", false], ["שלום", false], ["hello", true],
      ["hello", undefined], ["hello", false], ["", false], ["hello", false],
    ] as const) {
      ui.batch(() => { setValue(text); setSelect(selected) })
      scene.tick()
      for (const [i, node] of nodes.entries()) {
        const selectable = selected ?? i >= 2
        expect(col.layoutChildren[i]).toBe(node)
        expect(node.children).toHaveLength(0)
        expect(node.spec.kind).toBe(selectable || text === "שלום" ? "paragraph" : "text")
        const reference = nodes[selected === undefined && i >= 2 ? 2 : 0]
        expect(node.bounds.height).toBe(reference.bounds.height)
        expect(node.textCache?.wrapped).toEqual(reference.textCache?.wrapped)
        expect(node.paragraphCache?.wrapped).toEqual(reference.paragraphCache?.wrapped)
        if (text === "hello") {
          const { x, y } = node.bounds
          expect(scene.input.drag({ x: x + 2, y: y + 8 }, { x: x + 32, y: y + 8 })).toBe(selectable)
        }
      }
    }
  } finally { scene.dispose() }
})

test("a spread can switch between runs and plain content without retaining link metadata", () => {
  const View = compileView(`
    import { Col, Paragraph, Text } from "@sunglint/ui"
    export default function View(p) {
      return <Col selectionScope>
        <Paragraph {...p.content()} width={160} height={20} onLink={p.open} />
        <Text {...p.masked()}>Pinned {p.count()}</Text>
      </Col>
    }`)
  class LinkRun {
    readonly text = "same"
    get href() { return "target" }
  }
  const rich = { runs: [new LinkRun()] }
  const [content, set] = ui.createSignal<Record<string, unknown>>(rich)
  const [count, setCount] = ui.createSignal(0)
  const opens: string[] = []
  let reads = 0
  const masked = () => { reads++; return {
    get text() { throw new Error("masked text") }, get children() { throw new Error("masked children") },
    get runs() { throw new Error("masked runs") },
  } }
  const scene = mountScene(() => createComponent(View, { content, count, masked, open: (href: string) => opens.push(href) }))
  try {
    scene.tick()
    const [para, pinned] = scene.tree.root.layoutChildren[0].layoutChildren
    for (const [props, text, link] of [
      [rich, "same", true], [{ children: "same" }, "same", false], [{}, "", false],
      [{ text: "again" }, "again", false], [rich, "same", true],
    ] as const) {
      set(props)
      setCount(n => n + 1)
      scene.tick()
      expect(para.spec.kind === "paragraph" && para.spec.props.runs).toEqual(link ? rich.runs : [{ text }])
      expect(pinned.spec.kind === "text" && pinned.spec.props.text).toBe("Pinned " + count())
      const before = opens.length
      scene.input.click({ x: 5, y: 10 })
      expect(opens.length - before).toBe(Number(link))
    }
    expect(reads).toBe(1)
    expect(opens).toEqual(["target", "target"])
  } finally { scene.dispose() }
})

test("a Button forwards its reactive children to the same Text across clicks", () => {
  const View = compileView(`
    import { Col, Row, Text, onCleanup } from "@sunglint/ui"
    function Button(props) {
      props.setup()
      onCleanup(props.cleanup)
      return <Row height={30} onClick={props.press}>
        <Text>{props.children}</Text>
      </Row>
    }
    export default p => <Col align="start">
      <Button setup={p.setup} cleanup={p.cleanup} press={p.press}>File: {p.label()}</Button>
    </Col>
  `)
  const labels = ["Go", "OK", "Save all changes", "Go"]
  const [index, setIndex] = ui.createSignal(0)
  let setups = 0, cleanups = 0
  const scene = mountScene(() => createComponent(View, {
    label: () => labels[index()], setup: () => setups++, cleanup: () => cleanups++, press: () => setIndex(i => i + 1),
  }))
  try {
    const [col] = scene.tree.root.layoutChildren
    const [row] = col.layoutChildren
    const [text] = row.layoutChildren
    for (const [i, label] of labels.entries()) {
      const previousWidth = row.bounds.width
      if (i) scene.input.click({ x: 10, y: 10 })
      const frame = scene.tick()
      if (i) {
        // The fixture font has equal character advances. Only a changed intrinsic width changes the parent's width.
        const resized = label.length !== labels[i - 1].length
        expect(row.bounds.width !== previousWidth).toBe(resized)
        expect(frame?.layoutPasses).toBe(1)
      }
      expect(col.layoutChildren[0]).toBe(row)
      expect(row.layoutChildren[0]).toBe(text)
      expect(text.spec.kind === "text" && text.spec.props.text).toBe("File: " + label)
      expect(text.children).toHaveLength(0)
      expect([setups, cleanups]).toEqual([1, 0])
    }
  } finally { scene.dispose() }
  expect([setups, cleanups]).toEqual([1, 1])
})

test("inline Text and explicit runs wrap, select and activate the same seven-run paragraph", () => {
  const View = compileView(`
    import { Paragraph, Text } from "@sunglint/ui"
    export default p => <Paragraph width={240} lineHeight={22} onLink={p.open}>
      {"Drag across this paragraph to select text across runs, including "}
      <Text font="500 13px monospace" color="accent">monospace tokens</Text>
      {", "}<Text href={p.href()}>highlighted docs</Text>
      {", and "}<Text strikethrough color="mutedText">deprecated flags</Text>.
    </Paragraph>
  `)
  const [href, setHref] = ui.createSignal<string | undefined>("https://sunglint.dev/docs/views/")
  const runs = (): ui.TextRun[] => [
    { text: "Drag across this paragraph to select text across runs, including " },
    { text: "monospace tokens", font: "500 13px monospace", color: "accent" },
    { text: ", " }, { text: "highlighted docs", href: href() },
    { text: ", and " }, { text: "deprecated flags", strikethrough: true, color: "mutedText" }, { text: "." },
  ]
  const opened: string[] = []
  const open = (url: string) => opened.push(url)
  const inline = mountScene(() => createComponent(View, { href, open }))
  const explicit = mountScene(() => ui.Paragraph({ width: 240, lineHeight: 22, get runs() { return runs() }, onLink: open }))
  try {
    inline.theme.set(testLight)
    explicit.theme.set(testLight)
    const [host] = inline.tree.root.layoutChildren
    for (const url of [href(), "/updated", undefined]) {
      setHref(url)
      inline.tick()
      explicit.tick()
      expect(inline.tree.root.layoutChildren[0]).toBe(host)
      expect(host.layoutChildren).toHaveLength(0)
      expect(host.spec.kind === "paragraph" && host.spec.props.runs).toEqual(runs())
      const lines = host.paragraphCache!.wrapped!.lines
      expect(lines.length).toBeGreaterThan(1)
      expect(lines).toEqual(explicit.tree.root.layoutChildren[0].paragraphCache!.wrapped!.lines)
      const linkLine = lines.find(line => line.fragments.some(f => f.source?.run === 3 && f.text.trim()))!
      const link = linkLine.fragments.find(f => f.source?.run === 3 && f.text.trim())!
      for (const scene of [inline, explicit]) {
        const before = opened.length
        scene.input.click({ x: link.x + link.advance / 2, y: linkLine.y + linkLine.height / 2 })
        expect(opened.slice(before)).toEqual(url ? [url] : [])
        const last = lines.at(-1)!
        scene.input.drag({ x: 0, y: lines[0].height / 2 }, { x: last.width, y: last.y + last.height / 2 })
        expect(scene.input.focus.copyText()).toBe(runs().map(run => run.text).join(""))
        expect(opened.length - before).toBe(Number(!!url))
      }
    }
  } finally { inline.dispose(); explicit.dispose() }
})

test("conditional and mapped spans snapshot reactive text and spread fields in document order", () => {
  const View = compileView(`
    import * as UI from "@sunglint/ui"
    export default p => <UI.Views.Paragraph {...p.outer} children={<>
      {p.rows().map(row => <UI.Text {...p.style()} href={row.url}>{row.label}</UI.Text>)}
      {p.tail() ? <UI.Views.Text underline text={p.tail()} /> : null}
    </>} />
  `)
  const [rows, setRows] = ui.createSignal([{ label: "one", url: "/1" }])
  const [tail, setTail] = ui.createSignal("")
  const [color, setColor] = ui.createSignal<ui.PaintColor>("accent")
  const style = { get color() { return color() }, get href(): string { throw new Error("masked href") },
    get text(): string { throw new Error("masked text") } }
  const tree = new FineTree()
  try {
    let snapshots = 0
    tree.mount(() => createComponent(View, { rows, tail, style: () => { snapshots++; return style }, outer: { get runs() { throw new Error("masked runs") } } }))
    const [host] = tree.root.layoutChildren
    for (let i = 0; i < 24; i++) {
      const previous = snapshots
      ui.batch(() => {
        setRows(Array.from({ length: i % 4 }, (_, j) => ({ label: String(i - j), url: "/" + j })))
        setTail(i % 2 ? "end" : "")
        setColor(i % 3 ? "accent" : "mutedText")
      })
      const expected: ui.TextRun[] = rows().map(row => ({ text: row.label, color: color(), href: row.url }))
      if (tail()) expected.push({ text: tail(), underline: true })
      expect(snapshots - previous).toBe(rows().length)
      expect(host.spec.kind === "paragraph" && host.spec.props.runs).toEqual(expected)
      expect(host.children).toHaveLength(0)
      expect(tree.root.layoutChildren[0]).toBe(host)
    }
  } finally { tree.dispose() }
})
