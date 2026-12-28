import { describe, expect, test } from "bun:test"
import { compileSolidTsx } from "../src/solid-compiler"

describe("Solid-style Setup-once JSX compiler", () => {
  test("lowers direct Store field selectors inside and outside JSX while preserving opaque callbacks and shadowed imports", () => {
    const source = `
      import { Rect, useStore as pick } from "@sunglint/ui"
      import * as UI from "@sunglint/ui"
      const first = pick(store, s => s.count)
      const second = pick(store, function(s) { return s[0] })
      const namespaced = UI.useStore(store, row => row.height)
      const large = pick(store, s => s[1e999])
      const typed = pick<State, number>(store, s => s.count)
      const opaque = pick(store, s => cache.get(s) ?? s.count)
      const asyncResult = pick(store, async s => s.count)
      function shadowed(pick) { return pick(store, s => s.count) }
      function custom(UI) { return UI.useStore(store, s => s.height) }
      export const View = () => <Rect width={pick(store, s => s["width"])()} />
    `
    const result = compileSolidTsx(source, "selector.tsx")!.code
    expect(result).toContain('const first = pick(store, "count")')
    expect(result).toContain("const second = pick(store, 0)")
    expect(result).toContain('const namespaced = UI.useStore(store, "height")')
    expect(result).toContain("const large = pick(store, 1e999)")
    expect(result).toContain("pick<State, number>(store, s => s.count)")
    expect(result).toContain('pick(store, "width")()')
    expect(result).toContain("pick(store, s => cache.get(s) ?? s.count)")
    expect(result).toContain("pick(store, async s => s.count)")
    expect(result).toContain("function shadowed(pick) { return pick(store, s => s.count) }")
    expect(result).toContain("function custom(UI) { return UI.useStore(store, s => s.height) }")
    expect(compileSolidTsx('import { useStore } from "@sunglint/ui"; const field = useStore(store, s => s.count)', "field.tsx")?.code)
      .toContain('useStore(store, "count")')
    expect(compileSolidTsx('import { useStore } from "@sunglint/ui"; const a = useStore(store, s => (s.count!)); const b = useStore(store, s => <number>s.total)', "field.ts")?.code)
      .toContain('useStore(store, "count")')
    expect(compileSolidTsx('import { useStore } from "@sunglint/ui"; const b = useStore(store, s => <number>s.total)', "field.ts")?.code)
      .toContain('useStore(store, "total")')
  })

  test("compiles host elements with static props, per-field bindStyle, bindProp, append, and insert", () => {
    const source = `
/** @jsxImportSource @sunglint/ui */
import { Row, Rect, Text, rawColor } from "@sunglint/ui"

export function BoardRow(props: { index: number; selected: boolean }) {
  return <Row gap={8} height={20}>
    <Rect width={12} height={12} style={{ radius: 3, fill: props.selected ? rawColor("#3b82f6") : rawColor("#d4d4d4") }} />
    <Text text={\`Item \${props.index}\`} width={80} />
    {props.selected ? <Text text="Selected" /> : null}
  </Row>
}
`
    const result = compileSolidTsx(source, "board-row.tsx")
    expect(result).toBeDefined()
    const code = result!.code
    expect(code).toContain('const _$t0 = _$template([{ kind: "row", parentIndex: -1, props: { gap: 8, height: 20 } }, { kind: "rect", parentIndex: 0, props: { width: 12, height: 12, style: { radius: 3 } } }, { kind: "text", parentIndex: 0, props: { width: 80 } }], [0, 1, 2], [0, 0, 36]);')
    expect(code).toContain('_$instantiate(_$t0)')
    expect(code).toContain('_$bindSlot(_el0[1], 3, () => (props.selected ? rawColor("#3b82f6") : rawColor("#d4d4d4")))')
    expect(code).toContain('_$bindSlot(_el0[2], 0, () => (`Item ${props.index}`))')
    expect(code).toContain('_$insert(')
    expect(code).not.toContain("<Row")
    expect(code).not.toContain("<Text")

    const unhoisted = compileSolidTsx(source, "board-row.tsx", { hoistTemplates: false })!.code
    expect(unhoisted).toContain('_$createHost("row", { gap: 8, height: 20 })')
    expect(unhoisted).toContain('_$createHost("rect", { width: 12, height: 12, style: { radius: 3 } })')
  })

  test("compiles user components with getter props, lazy JSX fallback, and render-prop children", () => {
    const source = `
import { For, Show, Text, createSignal } from "@sunglint/ui"

export function App() {
  const [items] = createSignal(["a", "b"])
  const [open] = createSignal(true)
  return <Show when={open()} fallback={<Text text="Closed" />}>
    <For each={items()}>{(item, index) => <Text text={\`\${index()}: \${item}\`} />}</For>
  </Show>
}
`
    const result = compileSolidTsx(source, "app.tsx")
    expect(result).toBeDefined()
    const code = result!.code
    expect(code).toContain("return Show({ get when() { return open() }")
    expect(code).toContain('get fallback() { return _$createHost("text", { text: "Closed" }) }')
    expect(code).toContain("For({ get each() { return items() },")
    // Render-prop function passed directly (not getter-wrapped)
    expect(code).toContain("children: (item, index) =>")
    expect(code).toContain("_$enterUntracked()")
    expect(code).toContain("_$exitUntracked(")
    expect(code).not.toContain("_$createComponent(")
  })

  test("uses mergeProps for components and one observed snapshot for host spreads", () => {
    const source = `
import { Rect } from "@sunglint/ui"

export function Box(props: { rest: Record<string, unknown>; w: number }) {
  const staticRest = { height: 10 }
  return <Rect {...staticRest} {...props.rest} width={props.w} />
}
export function Wrap(props: { Comp: any; rest: Record<string, unknown>; n: number }) {
  const C = props.Comp
  return <C {...props.rest} count={props.n} />
}
`
    const result = compileSolidTsx(source, "spread.tsx")
    expect(result).toBeDefined()
    expect(result!.code).toContain('_$createSpreadHost("rect",')
    expect(result!.code).toContain("_$mergeProps(staticRest, () => (props.rest), { get width() { return props.w } })")
    expect(result!.code).toContain("_$mergeProps(() => (props.rest), { get count() { return props.n } })")
  })

  test("merges host spreads and attributes in attribute order so later attributes win", () => {
    const source = `
import { Rect } from "@sunglint/ui"

export function Box(props: { rest: Record<string, unknown>; w: number }) {
  return <Rect height={4} {...props.rest} width={props.w} onPointerDown={() => {}} />
}
`
    const code = compileSolidTsx(source, "host-spread.tsx")!.code
    expect(code).toContain(
      '_$createSpreadHost("rect", _$mergeProps({ height: 4 }, () => (props.rest), { get width() { return props.w }, onPointerDown: () => {} }))',
    )
    expect(code).not.toContain("snapshotProps")
    expect(code).not.toContain("_$bindProp(")
  })

  test("wraps dynamic expressions inside fragments and multi-child components and handles explicit children attributes", () => {
    const source = `
import { Col, Text } from "@sunglint/ui"

export function Frag(props: { show: boolean }) {
  return <><Text text="a" />{props.show && <Text text="b" />}</>
}
export function CardWrap(props: { Card: any; show: boolean }) {
  const Card = props.Card
  return <Card><Text text="title" />{props.show && <Text text="body" />}</Card>
}
export function Forward(props: { Card: any; children?: any }) {
  const Card = props.Card
  return <Col children={props.children} />
}
export function BodyWins(props: { Card: any; alt?: any }) {
  const Card = props.Card
  return <Card children={props.alt}><Text text="body" /></Card>
}
`
    const code = compileSolidTsx(source, "frag.tsx")!.code
    expect(code).toContain('[ _$createHost("text", { text: "a" }), () => (props.show && _$createHost("text", { text: "b" })) ]'.replace("[ ", "[").replace(" ]", "]"))
    expect(code).toContain('Card({ get children() { return [_$createHost("text", { text: "title" }), () => (props.show && _$createHost("text", { text: "body" }))] } })')
    expect(code).toContain("_$insert(_el4, () => (props.children));")
    // BodyWins must not emit duplicate `children` properties in the same literal.
    expect(code).not.toContain("props.alt")
    expect(code).toContain('Card({ get children() { return _$createHost("text", { text: "body" }) } })')
  })

  test("binds nested style objects as one dynamic field and follows aliased host imports", () => {
    const source = `
import { Rect as Tile, Text } from "@sunglint/ui"

export function Swatch(props: { hot: boolean }) {
  return <Tile style={{ radius: 4, hover: { fill: props.hot ? "accent" : "surface" }, fill: "surface" }}>
    <Text text="x" />
  </Tile>
}
`
    const code = compileSolidTsx(source, "alias.tsx")!.code
    expect(code).toContain('const _$t0 = _$template([{ kind: "rect", parentIndex: -1, props: { style: { radius: 4, fill: "surface" } } }, { kind: "text", parentIndex: 0, props: { text: "x" } }], [0], [0, 36]);')
    expect(code).toContain('_$setStateStyle(_el0[0], 0, props.hot ? "accent" : "surface", void 0, void 0, _t0)')
    expect(code).not.toContain("createComponent(Tile")
  })

  test("routes composites such as Resizer, Overlay and Canvas through createComponent with lazy children", () => {
    const source = `
import { Overlay, Resizer, Canvas, Text } from "@sunglint/ui"

export function App(props: { open: boolean }) {
  return <Resizer value={props.open ? 240 : 0} onChange={() => {}}>
    <Overlay open={props.open} placement={{ kind: "center" }}><Text text="Dialog" /></Overlay>
    <Canvas draw={() => {}} />
  </Resizer>
}
`
    const code = compileSolidTsx(source, "composites.tsx")!.code
    expect(code).toContain("Resizer({ get value() { return props.open ? 240 : 0 }, onChange: () => {},")
    expect(code).toContain('Overlay({ get open() { return props.open }, placement: { kind: "center" }, get children() { return _$createHost("text", { text: "Dialog" }) } })')
    expect(code).toContain("Canvas({ draw: () => {} })")
    expect(code).not.toContain("_$createComponent(")
  })

  test("list components and custom callbacks obey the same expression rules", () => {
    const code = compileSolidTsx(`
import { LazyList as Feed, Rect } from "@sunglint/ui"
export const View = p => <Feed {...p.inputs} items={p.rows()} itemKey={p.key}
  renderItem={(v => <Rect id={v} />) satisfies Callback} customCallback={p.choose()} model={class { static child = <Rect /> }} />
`, "list.tsx")!.code
    expect(code).toContain("Feed(_$mergeProps(")
    expect(code).toContain("get items() { return p.rows() }")
    expect(code).toContain("get itemKey() { return p.key }")
    expect(code).toContain("get customCallback() { return p.choose() }")
    expect(code).toContain('renderItem: (v => _$createHost("rect", { id: v })) satisfies Callback')
    expect(code).toContain('get model() { return class { static child = _$createHost("rect") } }')
    expect(code).not.toContain("lazy-list")
  })

  test("compiles files that only use other components and skips files that name another JSX runtime", () => {
    const wrapper = `
import { Card } from "./card"
export const A = (props: { n: number }) => <Card count={props.n}><Card /></Card>
`
    const wrapperCode = compileSolidTsx(wrapper, "wrapper.tsx")!.code
    expect(wrapperCode).toContain("Card({ get count() { return props.n }")
    const react = `/** @jsxImportSource react */\nexport const B = () => <div />`
    expect(compileSolidTsx(react, "react.tsx")).toBeUndefined()
    expect(compileSolidTsx(wrapper, "strict.tsx", { requireRuntimeImport: true })).toBeUndefined()
  })

  test("imports generated helpers from @sunglint/ui/compiler-runtime by default", () => {
    const source = `
import { Rect } from "@sunglint/ui"
export const Box = (props: { w: number }) => <Rect width={props.w} />
`
    const code = compileSolidTsx(source, "helpers.tsx")!.code
    expect(code).toContain('from "@sunglint/ui/compiler-runtime";')
    expect(code).not.toContain('as _$createHost } from "@sunglint/ui"')

    const custom = compileSolidTsx(source, "helpers.tsx", { helperModule: "@custom/helpers" })!.code
    expect(custom).toContain('from "@custom/helpers";')
  })

  test("respects lexical scope when local bindings shadow host primitives or rawColor", () => {
    const source = `
import { Col, Rect, Text, rawColor } from "@sunglint/ui"

export function Outer(props: { label: string }) {
  type Rect = { custom: true }
  const info: Rect = { custom: true }
  void info
  return <Col>
    <Rect style={{ fill: rawColor("#112233") }} />
    <Text text={props.label} />
    {(() => {
      const Text = (p: { text: string }) => <Rect width={p.text.length} />
      return <Text text={props.label} />
    })()}
  </Col>
}

export function ShadowedParam(Rect: (p: { width: number }) => unknown, rawColor: (v: string) => string) {
  return <Rect width={12} fill={rawColor("#fff")} />
}

export function ShadowedRawColor(rawColor: (v: string) => unknown) {
  return <Rect style={{ fill: rawColor("#112233") }} />
}
`
    const code = compileSolidTsx(source, "shadow.tsx")!.code
    // Outer <Col>, <Rect> (despite `type Rect`), static rawColor("#112233"), and outer <Text> are host-lowered into a hoisted template.
    expect(code).toContain('const _$t0 = _$template([{ kind: "col", parentIndex: -1 }, { kind: "rect", parentIndex: 0, props: { style: { fill: rawColor("#112233") } } }, { kind: "text", parentIndex: 0 }], [0, 2], [0, 0, 36]);')
    expect(code).not.toContain('_$setSlot(_el0[1], 3, rawColor("#112233"))')
    expect(code).toContain('_$bindSlot(_el0[1], 0, () => (props.label))')
    // Inner shadowed `const Text = ...` must be called as a direct untracked component, not lowered to createHost("text").
    expect(code).toContain("return Text({ get text() { return props.label } })")
    // Parameter-shadowed `Rect` must be called as a direct untracked component, and shadowed `rawColor` must be treated as dynamic.
    expect(code).toContain('return Rect({ width: 12, get fill() { return rawColor("#fff") } })')
    // Shadowed `rawColor` inside host `style` must bind dynamically instead of folding into static style.
    expect(code).toContain('_$bindSlot(_el2, 3, () => (rawColor("#112233")))')
  })

  test("hoists pure static host subtrees to zero-IIFE instantiate and preserves interleaved child order and local scope safety", () => {
    const source = `
import { Col, Row, Rect, Text } from "@sunglint/ui"

export function PureCard() {
  return <Col padding={12} gap={8}>
    <Row gap={4}>
      <Rect width={16} height={16} style={{ radius: 4, fill: "#112233" }} />
      <Text text="Static Title" />
    </Row>
  </Col>
}

export function MixedCard(props: { show: boolean; pad: number; label: string; color: string }) {
  const localConst = "#334455"
  let localVar = props.color
  return <Col padding={props.pad}>
    <Row gap={4}><Text>Header</Text></Row>
    {props.show && <Text text={props.label} />}
    <Row gap={2}><Rect width={8} height={8} style={{ fill: localConst }} /><Rect width={4} height={4} style={{ fill: localVar }} /><Text>Footer</Text></Row>
  </Col>
}
`
    const code = compileSolidTsx(source, "templates.tsx")!.code
    // Pure static subtree emits a single top-level template and a direct `_$instantiate(_$t0)[0]` expression with no IIFE.
    expect(code).toContain('const _$t0 = _$template([{ kind: "col", parentIndex: -1, props: { padding: 12, gap: 8 } }, { kind: "row", parentIndex: 0, props: { gap: 4 } }, { kind: "rect", parentIndex: 1, props: { width: 16, height: 16, style: { radius: 4, fill: "#112233" } } }, { kind: "text", parentIndex: 1, props: { text: "Static Title" } }], [0], [0, 0, 0, 36]);')
    expect(code).toContain("return _$instantiate(_$t0)[0]")
    // Interleaved dynamic slot stays inside ONE unified parent template `_$t1` and inserts before the trailing Row anchor (`_el0[2]`).
    // Compile-time literal `const localConst` folds into `_$t1`; mutable/runtime `localVar` MUST NOT leak into module top-level `_$t1`.
    expect(code).toContain('const _$t1 = _$template([{ kind: "col", parentIndex: -1 }, { kind: "row", parentIndex: 0, props: { gap: 4 } }, { kind: "text", parentIndex: 1, props: { text: "Header" } }, { kind: "row", parentIndex: 0, props: { gap: 2 } }, { kind: "rect", parentIndex: 3, props: { width: 8, height: 8, style: { fill: "#334455" } } }, { kind: "rect", parentIndex: 3, props: { width: 4, height: 4 } }, { kind: "text", parentIndex: 3, props: { text: "Footer" } }], [0, 5, 3], [0, 0, 36, 0, 0, 0, 36]);')
    expect(code).not.toContain('const _$t2')
    expect(code).not.toContain('fill: localConst')
    expect(code).not.toContain('fill: localVar')
    expect(code).toContain('_$setSlot(_el0[1], 3, localVar)')
    expect(code).toContain('_$insert(_el0[0], () => (props.show && (() => { const _el1 = _$createHost("text"); _$bindSlot(_el1, 0, () => (props.label)); return _el1; })()), _el0[2])')
  })

  test("hoists leading-dynamic and middle-component subtrees into one template using anchor slots and allows static hoistable class (C4)", () => {
    const source = `
import { Col, Rect, Row, Show, Spacer, Text } from "@sunglint/ui"

const CARD_CLASS = { __sunglintTw: true as const, box: { gap: 4 } }

export function LeadingDynamic(props: { show: boolean; Badge: any }) {
  const Badge = props.Badge
  return <Row class={CARD_CLASS}>
    <Show when={props.show}><Text text="Lead" /></Show>
    <Text text="Title" />
    <Badge />
    <Spacer />
    <Text text="Right" />
  </Row>
}
`
    const code = compileSolidTsx(source, "anchors.tsx")!.code
    // All 4 static hosts (Row, Text("Title"), Spacer, Text("Right")) hoist into ONE template `_$t0` despite leading <Show> and middle <Badge />!
    expect(code).toContain("let _$t0;")
    expect(code).toContain("_$instantiate(_$t0 ??= _$template(")
    expect(code).toContain("class: CARD_CLASS")
    expect(code).toContain("_$appendBefore(_el1[0], _el1[1], (() => { const _u0 = _$enterUntracked(); try { return Show(")
    expect(code).toContain("_$appendBefore(_el1[0], _el1[2], (() => { const _u1 = _$enterUntracked(); try { return Badge({}); } finally { _$exitUntracked(_u1); } })())")
    expect(code).not.toContain('_$createHost("row"')
    expect(code).not.toContain('_$createHost("spacer"')
  })

  test("hoists module const palettes, pure helpers, and <For>/<Index>/<LazyList> plain item reads without false bindings", () => {
    const source = `
import { Col, For, Index, LazyList, Rect, Row, Text, rawColor, withAlpha } from "@sunglint/ui"

export function OrderRow(props: { endPadding?: number }) {
  return <Row padding={{ left: 24, right: 24 }} style={{ fill: C.card, borderBottom: { width: 1, color: C.rule }, hover: { fill: C.hover } }}>
    <Text text="Title" font={font(14)} color={C.muted} />
    <Rect width={12} height={12} style={{ fill: withAlpha(C.accent, 0.5), radius: RADIUS }} />
  </Row>
}

const RADIUS = 6
const C = {
  card: rawColor("#ffffff"),
  muted: rawColor("#71717a"),
  rule: rawColor("#e4e4e7"),
  hover: rawColor("#f4f4f5"),
  accent: rawColor("#3b82f6"),
}
const STATUS = {
  paid: { label: "Paid", color: C.accent },
  open: { label: "Open", color: C.muted },
}
const font = (size: number) => \`\${size}px system-ui\`

export function OrderList(props: { items: () => { customer: string; status: "paid" | "open"; live: () => number }[] }) {
  return <Col>
    <For each={props.items()}>{(item, index) => {
      const st = STATUS[item.status]
      return <Row>
        <Text text={item.customer} color={st.color} />
        <Text text={st.label} />
        <Text text={String(item.live())} />
        <Text text={String(index())} />
      </Row>
    }}</For>
    <Index each={props.items()}>{(item, idx) => <Rect width={idx * 10} height={item().live()} />}</Index>
    <LazyList items={props.items()} itemKey={o => o.customer} renderItem={(item, index) =>
      <Row><Text text={item.customer} /><Text text={String(index())} /></Row>
    } />
  </Col>
}
`
    const code = compileSolidTsx(source, "orders.tsx")!.code
    // OrderRow uses lazy template init (zero TDZ despite C/font declared below!) and ZERO bindProp/bindStyle!
    expect(code).toContain("let _$t0;")
    expect(code).toContain("_$instantiate(_$t0 ??= _$template(")
    expect(code).toContain("fill: C.card")
    expect(code).toContain("font: font(14)")
    expect(code).toContain("radius: 6")
    const orderRowSlice = code.slice(code.indexOf("export function OrderRow"), code.indexOf("const RADIUS"))
    expect(orderRowSlice).not.toContain("_$bindProp")
    expect(orderRowSlice).not.toContain("_$bindStyle")
    expect(orderRowSlice).not.toContain("_$bindSlot")

    // Inside <For>: item.customer, st.color, st.label use setSlot (no bindSlot/bindProp), while item.live() and index() stay dynamic!
    expect(code).toContain('_$setSlot(_el1[1], 0, item.customer)')
    expect(code).toContain('_$setSlot(_el1[1], 2, st.color)')
    expect(code).toContain('_$setSlot(_el1[2], 0, st.label)')
    expect(code).toContain('_$bindSlot(_el1[3], 0, () => (String(item.live())))')
    expect(code).toContain('_$bindSlot(_el1[4], 0, () => (String(index())))')

    // Inside <Index>: idx * 10 is static in createHost seed, item().live() stays dynamic!
    expect(code).toContain('_$createHost("rect", { width: idx * 10 })')
    expect(code).toContain('_$bindSlot(_el2, 7, () => (item().live()))')

    // Inside <LazyList>: item.customer uses setSlot, index() stays dynamic!
    expect(code).toContain('_$setSlot(_el3[1], 0, item.customer)')
    expect(code).toContain('_$bindSlot(_el3[2], 0, () => (String(index())))')
  })

  test("coalesces same-source dynamic bindings into one bindEffect while keeping disjoint signals and keyed reads separate", () => {
    const source = `
import { Col, Rect, Row, Text, createSignal } from "@sunglint/ui"

export function OrderRow(props: { order: { customer: string; numberText: string; color: string; status: string }; endPadding?: number }) {
  return <Row>
    <Text text={props.order.customer} color={props.order.color} />
    <Text text={props.order.numberText} />
    <Rect width={12} height={12} style={{ fill: props.order.color }} />
    <Rect width={props.endPadding ?? 24} height={4} />
  </Row>
}

export function KeyedList(props: { id: number }) {
  const [sel] = createSignal(0)
  return <Col>
    <Rect width={sel() === 1 ? 20 : 10} />
    <Rect width={sel() === 2 ? 20 : 10} />
  </Col>
}
`
    const code = compileSolidTsx(source, "coalesce.tsx")!.code
    const orderSlice = code.slice(code.indexOf("export function OrderRow"), code.indexOf("export function KeyedList"))
    // All 4 `props.order.*` bindings collapse into 1 `_$bindEffect` using `_$setSlot`, while `props.endPadding` stays in its own `_$bindSlot`.
    expect(orderSlice.match(/_\$bindEffect\(/g)).toHaveLength(1)
    expect(orderSlice.match(/_\$bindSlot\(/g)).toHaveLength(1)
    expect(orderSlice).not.toContain("_$bindProp(")
    expect(orderSlice).not.toContain("_$bindStyle(")
    expect(orderSlice).toContain('_$bindSlot(_el0[4], 6, () => (props.endPadding ?? 24))')

    // KeyedReads (`_$selectKey`) must NEVER coalesce across distinct keys!
    const keyedSlice = code.slice(code.indexOf("export function KeyedList"))
    expect(keyedSlice).not.toContain("_$bindEffect(")
    expect(keyedSlice.match(/_\$selectKey\(/g)).toHaveLength(2)
  })

  test("converges component getter props and proves non-getter props across multi-level closed intra-module components (C3)", () => {
    const source = `
import { LazyList, Rect, Row, Text, rawColor } from "@sunglint/ui"

const ORDERS = [
  { id: 1, customer: "Ada", status: "paid", color: rawColor("#22c55e") },
  { id: 2, customer: "Lin", status: "open", color: rawColor("#f59e0b") },
]
const order = (i: number) => ORDERS[i]

function OrderBadge(props: { status: string; color: ReturnType<typeof rawColor> }) {
  return <Row>
    <Rect width={8} height={8} style={{ fill: props.color, radius: 4 }} />
    <Text text={props.status} />
  </Row>
}

function OrderRow(props: { order: (typeof ORDERS)[number]; endPadding?: number }) {
  return <Row padding={{ left: 24, right: props.endPadding ?? 24 }}>
    <Text text={props.order.customer} />
    <OrderBadge status={props.order.status} color={props.order.color} />
  </Row>
}

export function OrderList(props: { ids: number[] }) {
  return <LazyList items={props.ids} itemKey={i => i} renderItem={i => <OrderRow order={order(i)} />} />
}
`
    const code = compileSolidTsx(source, "order-list.tsx")!.code
    // renderItem passes order(i) without `get order()` because `order` is pureScalar returning plainData and `i` is LazyList item.
    expect(code).toContain("return OrderRow({ order: order(i) })")
    expect(code).not.toContain("get order()")
    // Multi-level propagation: OrderRow's `props.order` is proven plainData, so `<OrderBadge ... />` has ZERO getters too!
    expect(code).toContain("return OrderBadge({ status: props.order.status, color: props.order.color })")
    expect(code).not.toContain("get status()")
    expect(code).not.toContain("get color()")
    // Neither OrderRow nor OrderBadge emits any bindProp, bindStyle, or bindEffect!
    const rowsSlice = code.slice(code.indexOf("function OrderBadge"), code.indexOf("export function OrderList"))
    expect(rowsSlice).not.toContain("_$bindProp(")
    expect(rowsSlice).not.toContain("_$bindStyle(")
    expect(rowsSlice).not.toContain("_$bindEffect(")
  })
})

test("text children compile to the same host binding as an explicit text property", () => {
  const imports = 'import * as UI from "@sunglint/ui"; import { Text as Label, Paragraph, Views as V } from "@sunglint/ui";'
  const compile = (view: string) => compileSolidTsx(imports + "export const View = p => " + view, "body.tsx")!.code
  for (const tag of ["Label", "Paragraph", "V.Text", "UI.Text", "UI.Views.Paragraph"]) {
    expect(compile(`<${tag}>Welcome &amp; hello</${tag}>`)).toBe(compile(`<${tag} text="Welcome &amp; hello" />`))
    expect(compile(`<${tag}>{p.value()}</${tag}>`)).toBe(compile(`<${tag} text={p.value()} />`))
    expect(compile(`<${tag} children={p.value()} />`)).toBe(compile(`<${tag} text={p.value()} />`))
    const mixed = compile(`<${tag}>Total {p.count()} / {p.limit()}</${tag}>`)
    expect(mixed.match(/_\$bindSlot\(/g)).toHaveLength(1)
    expect(mixed).not.toMatch(/_\$(?:append|insert)\(/)
  }
  expect(compile('<Label>{(0, "kept")}</Label>')).toContain('text: (0, "kept")')
  expect(() => compile("<Label text='other'>body</Label>")).toThrow("one text source")
  const rich = compile('<Paragraph>Before <Label href="/docs">Docs</Label>.</Paragraph>')
  expect(rich.match(/_\$createHost\(/g)).toHaveLength(1)
  expect(rich).toContain('runs: [')
  expect(rich).not.toMatch(/_\$(?:append|insert|bindProp|bindSlot)\(/)
  const changing = compile('<UI.Paragraph>{p.on() && <V.Text color={p.color()}>{p.name()}</V.Text>}</UI.Paragraph>')
  expect(changing.match(/_\$bindSlot\(/g)).toHaveLength(1)
  expect(changing).not.toMatch(/_\$(?:append|insert)\(/)
  expect(() => compile("<Paragraph><Box /></Paragraph>")).toThrow("inline Text")
  expect(() => compile("<Paragraph>{p.ok && <UI.Rect />}</Paragraph>")).toThrow("inline Text")
  expect(() => compile("<Paragraph><Label width={12}>x</Label></Paragraph>")).toThrow("width")
  expect(() => compile("<Paragraph><Label text='x'>y</Label></Paragraph>")).toThrow("one text source")
  expect(() => compile("<Paragraph runs={[]}>a<Label>b</Label></Paragraph>")).toThrow("one text source")
  expect(() => compile('<Label href="/docs">Docs</Label>')).toThrow("inside Paragraph")
  expect(() => compile('<Label>{p.on() && <UI.Rect />}</Label>')).toThrow("plain text")
  expect(() => compile('((Label) => <Paragraph><Label>x</Label></Paragraph>)(p.Other)')).toThrow("inline Text")
})
