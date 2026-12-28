import { expect, test } from "bun:test"
import * as ui from "@sunglint/ui"
import * as runtime from "@sunglint/ui/compiler-runtime"
import { createComponent, FineTree } from "@sunglint/ui/host"
import { getDefaultTailwindCompiler, transformTailwindTsx } from "@sunglint/tailwind/browser"
import { random } from "../../ui/test/harness"
import { compileLiveTsx } from "../src/browser"
import { compileSolidTsx } from "../src/solid-compiler"

const prefix = 'import { Paragraph, Rect, Text, createSignal as make } from "@sunglint/ui";'
const lower = (source: string) => compileSolidTsx(prefix + source, "selection.tsx")!.code

test("strict host projections resolve lexical signals, aliases, wrapped keys and either operand order", () => {
  const code = lower(`
    import * as UI from "@sunglint/ui"
    const [tab, change] = UI.createSignal<string>("a")
    const [other] = make(0)
    function row(i) {
      return <Rect selected={tab() === (i as string)} width={i !== tab() ? 20 : 10}
        style={{ radius: other() === -0 ? 1 : 0, fill: "red" }} />
    }
    const Title = () => <Text>{tab() === "a" ? "A" : "B"}</Text>
    const Live = () => <Rect selected={tab() === other()} />
  `)
  expect(code).toContain('_$selectKey(tab, i)')
  expect(code).toContain('!_$selectKey(tab, i) ? 20 : 10')
  expect(code).toContain('_$selectKey(other, -0)')
  expect(code).toContain('_$selectKey(tab, "a")')
  expect(code).toContain('_$selectKey(tab, other())')
  expect(code.match(/selectKey as/g)).toHaveLength(1)
})

test("inference stays inside one pure binding and rejects opaque reads, writes and shadowing", () => {
  const ordinary = [
    'function row(selected, i) { return <Rect selected={selected() === i} /> }',
    'function row(make, i) { const [selected] = make(0); return <Rect selected={selected() === i} /> }',
    'function row(i) { const selected = props.get; return <Rect selected={selected() === i} /> }',
    'function row(i) { const [selected] = make(0, { equals: false }); return <Rect selected={selected() === i} /> }',
    'function row(i) { let [selected] = make(0); return <Rect selected={selected() === i} /> }',
    'function row(i) { const view = <Rect selected={selected() === i} />; i++; return view }',
    'function row(i) { const view = <Rect selected={selected() === i} />; i!++; return view }',
    'function row(i) { (i as number) = next; return <Rect selected={selected() === i} /> }',
    'function row(i) { eval("i=1"); return <Rect selected={selected() === i} /> }',
    'declare const i: number; const row = () => <Rect selected={selected() === i} />',
    'function row(i) { const assign = () => { [i] = next }; return <Rect selected={selected() === i} /> }',
    'function row(i) { for (i of list) save(<Rect selected={selected() === i} />) }',
    'function row(i) { const _$selectKey = bad; return <Rect selected={selected() === i} /> }',
    'function row(i) { return <Widget selected={selected() === i} /> }',
    'function row(i) { return <Rect {...props} selected={selected() === i} /> }',
    'function row(i) { return <Rect onClick={() => selected() === i} /> }',
    'function row(i) { return <Text>{selected() === i ? "Y" : "N"}{log()}</Text> }',
    ...['selected() == i', 'selected(1) === i', 'selected() === i.id', 'selected() === read()',
      'selected() === i ? log() : 0', '(audit(), selected() === i)', 'log(selected() === i)',
      'selected() === i || trace()', 'Object.is(selected(), i)', 'selected() === free'].map(expr =>
        `function row(i) { return <Rect selected={${expr}} /> }`),
  ]
  for (const body of ordinary) expect(lower('const [selected] = make(0);' + body), body).not.toContain("selectKey as _$selectKey")
  const typed = prefix + 'const [selected] = make(0); const App = () => <Rect selected={selected() === 1} />'
  expect(compileSolidTsx(typed, "app.tsx", { helperModule: "custom" })!.code).not.toContain("selectKey")
  expect(compileSolidTsx(typed.replace("@sunglint/ui", "custom"), "app.tsx", { runtimeModule: "custom" })!.code)
    .not.toContain("selectKey")
})

test("Tailwind data patches can narrow their guard, but opaque sibling reads keep the whole subscription", async () => {
  const compiler = await getDefaultTailwindCompiler()
  // Multi-field conditional class goes through `_mergeTwHostProps`, testing `isolatedSpread` sibling guards.
  for (const [extra, eligible] of [['width={10}', true], ['key={i}', true], ['onClick={() => click(i)}', true],
    ['width={read()}', false], ['id={props.id}', false], ['data={opaque}', false], ['{...props}', false]] as const) {
    const source = prefix + `const [active] = make(0)
      const row = i => <Rect ${extra} class={active() === i ? "bg-accent rounded-sm" : "bg-s1 rounded-lg"} />`
    const transformed = transformTailwindTsx(source, { compiler })!
    const code = compileSolidTsx(transformed, "app.tsx")!.code
    expect(code.includes("_$selectKey(active, i)"), extra).toBe(eligible)
  }
  // Single-field conditional class splits directly into static props + one `bindSlot` without `_mergeTwHostProps`,
  // keeping disjoint sibling reads in their own independent bindings while narrowing the fill slot.
  const splitSrc = prefix + `const [active] = make(0)
    const row = i => <Rect width={read()} class={active() === i ? "bg-accent rounded-sm" : "bg-s1 rounded-sm"} />`
  const splitTransformed = transformTailwindTsx(splitSrc, { compiler })!
  expect(splitTransformed).not.toContain("mergeTwHostProps")
  const splitCode = compileSolidTsx(splitTransformed, "app.tsx")!.code
  expect(splitCode).toContain("_$selectKey(active, i)")
  expect(splitCode).not.toContain("_$createTwHost(")
  const paragraph = transformTailwindTsx(prefix + `
    const [active] = make(0)
    const row = i => <Paragraph><Text class={active() === i ? "text-text" : "text-muted-text"}>A</Text>{read()}</Paragraph>
  `, { compiler })!
  expect(compileSolidTsx(paragraph, "app.tsx")!.code).not.toContain("selectKey")
})

type Controller = { change: ui.Setter<unknown>; key: ui.Setter<unknown> }
test("compiled host selection agrees with strict equality through duplicate keys, dynamic keys, batches and remounts", () => {
  const compiled = compileLiveTsx(`
    import { Rect, createSignal } from "@sunglint/ui"
    const [selected, change] = createSignal(0)
    const [dynamic, key] = createSignal(1)
    export default function App(p) {
      p.connect({ change, key })
      return <>{p.keys.map(i => <Rect width={selected() === i ? 2 : 1} />)}
        <Rect width={selected() !== dynamic() ? 1 : 2} /></>
    }
  `, { sandbox: "strict" })
  if (!compiled.ok) throw new Error(compiled.diagnostics.map(error => error.message).join("\n"))
  let reads = 0
  const loaded = compiled.evaluate(id => id === "@sunglint/ui" ? ui : {
    ...runtime, selectKey(source: () => unknown, key: unknown) { reads++; return runtime.selectKey(source, key) },
  })
  if (!loaded.ok) throw new Error(loaded.diagnostic.message)
  const View = loaded.component as (props: Record<string, unknown>) => ui.Child
  const keys = [-0, 0, 1, 1, NaN, "1", null, undefined, false, 1n, Symbol(), {}, {}]
  const next = random(99203)
  const pick = () => keys[Math.floor(next() * keys.length)]
  let control!: Controller
  const trees: FineTree[] = []
  const mount = () => {
    const tree = new FineTree()
    trees.push(tree)
    tree.mount(() => createComponent(View, { keys, connect(c: Controller) { control = c } }))
  }
  try {
    mount()
    expect(reads).toBe(keys.length + 1)
    let selected: unknown = 0, dynamic: unknown = 1
    for (let i = 0; i < 400; i++) {
      if (i % 30 === 0) mount()
      if (i % 30 === 17) trees.shift()!.dispose()
      const before = selected
      reads = 0
      ui.batch(() => {
        if (i % 3 === 0) control.change(pick())
        if (i % 5 === 0) control.key(dynamic = pick())
        control.change(selected = pick())
      })
      const values = [...keys, dynamic]
      if (i % 5) {
        const changed = values.filter(key => (key === selected) !== (key === before))
        expect(reads, `step ${i}`).toBe(changed.length * trees.length)
      }
      for (const tree of trees) expect(tree.root.layoutChildren.map(n => n.spec.props.width))
        .toEqual(values.map(key => key === selected ? 2 : 1))
    }
  } finally { for (const tree of trees) tree.dispose() }
  reads = 0
  control.change(1)
  expect(reads).toBe(0)
})

test("short-circuit reads rebind while an opaque projection still runs for every actual source change", () => {
  const compiled = compileLiveTsx(`
    import { Rect, createSignal } from "@sunglint/ui"
    export default function View(p) {
      const [a, set] = createSignal(0)
      const [b, key] = createSignal(1)
      p.connect({ change: set, key })
      return <>
        <Rect width={a() === 1 || a() === 2 ? 2 : 1} />
        <Rect width={a() !== 2 && a() === b() ? 2 : 1} />
        <Rect width={a() === 1 ? p.log(2) : p.log(1)} />
      </>
    }
  `)
  if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join("\n"))
  expect(compiled.code.match(/_\$selectKey\(/g)).toHaveLength(4)
  const loaded = compiled.evaluate(id => id === "@sunglint/ui" ? ui : runtime)
  if (!loaded.ok) throw new Error(loaded.diagnostic.message)
  const tree = new FineTree()
  const next = random(196)
  let control!: Controller, calls = 0, a = 0, b = 1, changes = 1
  try {
    tree.mount(() => createComponent(loaded.component as (props: Record<string, unknown>) => ui.Child, {
      connect(c: Controller) { control = c },
      log(n: number) { calls++; return n },
    }))
    for (let i = 0; i < 256; i++) {
      const old = a
      ui.batch(() => {
        if (next() < 0.5) control.key(b = Math.floor(next() * 4))
        if (next() < 0.8) control.change(a = Math.floor(next() * 4))
      })
      if (a !== old) changes++
      expect(calls).toBe(changes)
      expect(tree.root.layoutChildren.map(n => n.spec.props.width))
        .toEqual([a === 1 || a === 2 ? 2 : 1, a !== 2 && a === b ? 2 : 1, a === 1 ? 2 : 1])
    }
  } finally { tree.dispose() }
})

test("0-arg createSignal, inert const callbacks/objects, and dark: Tailwind variants keep keyed inference and theme reactivity", async () => {
  const compiler = await getDefaultTailwindCompiler()
  const zeroArg = lower(`
    const [picked] = make<string>()
    const row = (id: string) => <Rect selected={picked() === id} />
  `)
  expect(zeroArg).toContain("_$selectKey(picked, id)")

  for (const [setup, extra, eligible] of [
    ['const onClick = () => {};', 'onClick={onClick}', true],
    ['function onSelect() {}', 'onClick={onSelect}', true],
    ['const CARD_W = 24;', 'width={CARD_W}', true],
    ['', 'accessibility={{ role: "option" }}', true],
    ['const opaque = getObj();', 'data={opaque}', false],
    ['const opaque = getObj();', 'accessibility={{ ref: opaque }}', false],
    ['function fn() {}; fn = other;', 'onClick={fn}', false],
  ] as const) {
    const source = prefix + `const [active] = make(0)\n${setup}\nconst row = (i: number) => <Rect ${extra} class={active() === i ? "bg-accent dark:bg-s2" : "bg-s1 dark:bg-s3"} />`
    const transformed = transformTailwindTsx(source, { compiler })!
    const code = compileSolidTsx(transformed, "app.tsx")!.code
    expect(code.includes("_$selectKey(active, i)"), `${setup} ${extra}`).toBe(eligible)
  }

  // Verify runtime equivalence & O(1) selection updates + live ThemeContext switching with dark: classes.
  const darkSource = `
    import { Col, Rect, ThemeContext, createSignal, fallbackTheme, signal } from "@sunglint/ui"
    const [active, setActive] = createSignal(0)
    const theme = signal({ ...fallbackTheme, mode: "light" })
    const noop = () => {}
    export default function App(p) {
      p.connect({ setActive, setTheme: (t) => theme.set(t) })
      return (
        <ThemeContext.Provider value={theme}>
          <Col>{[0, 1, 2, 3, 4].map(i => (
            <Rect
              onClick={noop}
              accessibility={{ role: "option" }}
              class={active() === i ? "bg-accent dark:bg-s2" : "bg-s1 dark:bg-s3"}
            />
          ))}</Col>
        </ThemeContext.Provider>
      )
    }
  `
  const twRuntime = await import("@sunglint/tailwind/runtime")
  const transformed = transformTailwindTsx(darkSource, { compiler })!
  const compiled = compileLiveTsx(transformed, { sandbox: "strict" })
  if (!compiled.ok) throw new Error(compiled.diagnostics.map(e => e.message).join("\n"))
  expect(compiled.code).toContain("_$selectKey(active, i)")
  let reads = 0
  const loaded = compiled.evaluate(id =>
    id === "@sunglint/ui" ? ui
    : id === "@sunglint/tailwind/runtime" ? twRuntime
    : { ...runtime, selectKey(s: () => unknown, k: unknown) { reads++; return runtime.selectKey(s, k) } },
  )
  if (!loaded.ok) throw new Error(loaded.diagnostic.message)
  let ctrl!: { setActive: ui.Setter<number>; setTheme: ui.Setter<ui.Theme> }
  const tree = new FineTree()
  try {
    tree.mount(() => createComponent(loaded.component as (p: Record<string, unknown>) => ui.Child, {
      connect(c: typeof ctrl) { ctrl = c },
    }))
    const fills = () => tree.root.layoutChildren[0].layoutChildren.map(n => (n.spec.props.style as { fill: string }).fill)
    expect(fills()).toEqual(["accent", "s1", "s1", "s1", "s1"])
    reads = 0
    ctrl.setActive(3)
    expect(reads).toBe(2)
    expect(fills()).toEqual(["s1", "s1", "s1", "accent", "s1"])
    ctrl.setTheme({ ...ui.fallbackTheme, mode: "dark" })
    expect(fills()).toEqual(["s3", "s3", "s3", "s2", "s3"])
    reads = 0
    ctrl.setActive(1)
    expect(reads).toBe(2)
    expect(fills()).toEqual(["s3", "s2", "s3", "s3", "s3"])
  } finally { tree.dispose() }
})

test("Show and Match boolean guards narrow keyed signal comparisons to O(1) while spreads and opaque components stay untouched", () => {
  const code = lower(`
    import { Match, Show, Switch } from "@sunglint/ui"
    const [tab, setTab] = make("a")
    const View = (id: string, spread: Record<string, unknown>) => <>
      <Show when={tab() === id}><Rect /></Show>
      <Show {...spread} when={tab() === id}><Rect /></Show>
      <Switch><Match when={tab() === "b"}><Rect /></Match></Switch>
      <Widget when={tab() === id} />
    </>
  `)
  // Unspread <Show> and <Match> use _$selectKey; spread <Show> and external <Widget> do not.
  expect(code.match(/_\$selectKey\(/g)).toHaveLength(2)
  expect(code).toContain("_$selectKey(tab, id)")
  expect(code).toContain('_$selectKey(tab, "b")')

  // Verify O(1) runtime notification count across 20 <Show> branches.
  const compiled = compileLiveTsx(`
    import { Col, Rect, Show, createSignal } from "@sunglint/ui"
    export default function App(p) {
      const [tab, setTab] = createSignal(0)
      p.connect({ setTab })
      return <Col>{Array.from({ length: 20 }, (_, i) => (
        <Show when={tab() === i}><Rect width={i + 1} /></Show>
      ))}</Col>
    }
  `, { sandbox: "strict" })
  if (!compiled.ok) throw new Error(compiled.diagnostics.map(e => e.message).join("\n"))
  let reads = 0
  const loaded = compiled.evaluate(id => id === "@sunglint/ui" ? ui : {
    ...runtime, selectKey(s: () => unknown, k: unknown) { reads++; return runtime.selectKey(s, k) },
  })
  if (!loaded.ok) throw new Error(loaded.diagnostic.message)
  let ctrl!: { setTab: ui.Setter<number> }
  const tree = new FineTree()
  try {
    tree.mount(() => createComponent(loaded.component as (p: Record<string, unknown>) => ui.Child, {
      connect(c: typeof ctrl) { ctrl = c },
    }))
    expect(reads).toBeGreaterThanOrEqual(20)
    expect(tree.root.layoutChildren[0].layoutChildren.map(n => n.spec.props.width)).toEqual([1])
    reads = 0
    ctrl.setTab(14)
    expect(reads).toBeLessThanOrEqual(4)
    expect(tree.root.layoutChildren[0].layoutChildren.map(n => n.spec.props.width)).toEqual([15])
  } finally { tree.dispose() }
})
