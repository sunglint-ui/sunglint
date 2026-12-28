import { describe, expect, test } from "bun:test"
import * as ui from "@sunglint/ui"
import * as compilerRuntime from "@sunglint/ui/compiler-runtime"
import { createComponent, FineTree, type HostNode } from "@sunglint/ui/host"
import { getDefaultTailwindCompiler, transformTailwindTsx } from "@sunglint/tailwind/browser"
import * as twRuntime from "@sunglint/tailwind/runtime"
import { random } from "../../ui/test/harness"
import { compileLiveTsx } from "../src/browser"
import { compileSolidTsx } from "../src/solid-compiler"

const resolver = (id: string): Record<string, unknown> | undefined => {
  if (id === "@sunglint/ui") return ui as unknown as Record<string, unknown>
  if (id === "@sunglint/ui/compiler-runtime") return compilerRuntime as unknown as Record<string, unknown>
  if (id === "@sunglint/tailwind/runtime") return twRuntime as unknown as Record<string, unknown>
}

interface TreeSnapshot {
  readonly kind: string
  readonly props: Record<string, unknown>
  readonly children: readonly TreeSnapshot[]
}

function snapshotNode(node: HostNode): TreeSnapshot {
  const raw = node.spec.props as Record<string, unknown>
  const props: Record<string, unknown> = {}
  for (const key of Object.keys(raw).sort()) {
    const v = raw[key]
    if (v === undefined || typeof v === "function") continue
    if (key === "style" && v && typeof v === "object") {
      const style: Record<string, unknown> = {}
      const styleObj = v as Record<string, unknown>
      for (const sk of Object.keys(styleObj).sort()) {
        const sv = styleObj[sk]
        if (sv !== undefined && typeof sv !== "function") style[sk] = sv
      }
      if (Object.keys(style).length > 0) props.style = style
    } else {
      props[key] = v
    }
  }
  return {
    kind: node.spec.kind,
    props,
    children: node.layoutChildren.map(snapshotNode),
  }
}

function mountLive(source: string, props: Record<string, unknown> = {}, sandbox: "none" | "strict" = "strict") {
  const compiled = compileLiveTsx(source, { sandbox, allowBareJsx: false })
  if (!compiled.ok) throw new Error(`Compile failed:\n${compiled.diagnostics.map(d => `${d.stage}: ${d.message}`).join("\n")}\n---\n${source}`)
  const evaluated = compiled.evaluate(resolver)
  if (!evaluated.ok) throw new Error(`Eval failed: ${evaluated.diagnostic.message}\n---\n${compiled.code}`)
  const tree = new FineTree()
  tree.mount(() => createComponent(evaluated.component as (p: Record<string, unknown>) => ui.Child, props))
  return { tree, code: compiled.code, exports: evaluated.exports }
}

describe("Compiler Invariants", () => {
  test("Invariant 1 (Last-Write-Wins): duplicate JSX attributes and duplicate style keys match JS object semantics across updates", () => {
    const source = `
      import { Col, Rect, Text, createSignal } from "@sunglint/ui"
      export default function App(p: { connect: (c: any) => void }) {
        const [a, setA] = createSignal(10)
        const [b, setB] = createSignal(20)
        const [o1, setO1] = createSignal(0.2)
        const [o2, setO2] = createSignal(0.8)
        p.connect({ setA, setB, setO1, setO2 })
        return (
          <Col>
            <Rect width={a()} width={100} />
            <Rect width={100} width={a()} />
            <Rect width={a()} width={b()} />
            <Rect style={{ opacity: o1(), opacity: 0.9, radius: 4 }} />
            <Rect style={{ opacity: 0.1, opacity: o1(), radius: a() }} />
            <Rect style={{ opacity: o1(), opacity: o2() }} />
            <Text text="first" text={\`val:\${a()}\`} />
          </Col>
        )
      }
    `
    let ctrl!: { setA: ui.Setter<number>; setB: ui.Setter<number>; setO1: ui.Setter<number>; setO2: ui.Setter<number> }
    const { tree } = mountLive(source, { connect(c: typeof ctrl) { ctrl = c } })
    try {
      const read = () => tree.root.layoutChildren[0].layoutChildren.map(snapshotNode)
      const expectAt = (a: number, b: number, o1: number, o2: number) => {
        const nodes = read()
        expect(nodes[0].props.width).toBe(100)
        expect(nodes[1].props.width).toBe(a)
        expect(nodes[2].props.width).toBe(b)
        expect(nodes[3].props.style).toEqual({ opacity: 0.9, radius: 4 })
        expect(nodes[4].props.style).toEqual({ opacity: o1, radius: a })
        expect(nodes[5].props.style).toEqual({ opacity: o2 })
        expect(nodes[6].props.text).toBe(`val:${a}`)
      }
      expectAt(10, 20, 0.2, 0.8)
      // Mutating shadowed earlier signals (`a` on node 0, `o1` on nodes 3 & 5) MUST NOT overwrite later winning fields!
      ctrl.setA(55)
      ctrl.setO1(0.45)
      expectAt(55, 20, 0.45, 0.8)
      ctrl.setB(77)
      ctrl.setO2(0.65)
      expectAt(55, 77, 0.45, 0.65)
    } finally {
      tree.dispose()
    }
  })

  test("Invariant 2 (Hygiene / Alpha-Equivalence): user identifiers colliding with _el*, _$*, _t*, and __sunglint_re* never capture or crash", () => {
    const source = `
      import { Col, Rect, Text, createSignal } from "@sunglint/ui"
      const _el0 = 40
      const _el1 = 15
      const _t0 = 1
      const _$createHost = 7
      const _$template = 4
      const _$instantiate = 5
      const _$t0 = 6
      const _$c0 = 9
      const _$bindProp = 3
      const _$bindStyle = 2
      const _$bindSlot = 11
      const _$setSlot = 13
      const _$bindEffect = 8
      const __sunglint_re0 = "safe"
      export default function App(p: { connect: (c: any) => void }) {
        const [n, setN] = createSignal(5)
        const [m, setM] = createSignal(1)
        const [r, setR] = createSignal(2)
        p.connect({ setN, setM, setR })
        return (
          <Col gap={_$createHost + _$bindProp}>
            <Rect width={_el0 + n()} height={_el1 + _$bindStyle} style={{ radius: _$bindStyle + n() }} />
            <Text>{__sunglint_re0}:{_el0 + _el1 + n() + _t0 - 1}</Text>
            <Rect id={String(m() + _$bindEffect)} width={m() + _$bindSlot - _$setSlot + 2} style={{ opacity: r() / 10 }} />
            {n() > 0 ? <Rect width={_$template + _$instantiate + _$t0} /> : null}
          </Col>
        )
      }
    `
    let ctrl!: { setN: ui.Setter<number>; setM: ui.Setter<number>; setR: ui.Setter<number> }
    const { tree, code } = mountLive(source, { connect(c: typeof ctrl) { ctrl = c } })
    try {
      // Synthetic helper aliases and hoisted template/tree names must rename away from colliding user bindings.
      expect(code).toContain("createHost: _$createHost$1")
      expect(code).toContain("template: _$template$1")
      expect(code).toContain("instantiate: _$instantiate$1")
      expect(code).toContain("let _$t1;")
      expect(code).toContain("_$t1 ??= _$template$1(")
      expect(code).toContain("bindStyle: _$bindStyle$1")
      expect(code).toContain("setSlot: _$setSlot$1")
      expect(code).toContain("bindEffect: _$bindEffect$1")
      expect(code).toContain("_$bindEffect$1(_t1 =>")
      const solidCode = compileSolidTsx(source, "hygiene.tsx")!.code
      expect(solidCode).toContain("createHost as _$createHost$1")
      expect(solidCode).toContain("template as _$template$1")
      expect(solidCode).toContain("instantiate as _$instantiate$1")
      expect(solidCode).toContain("bindEffect as _$bindEffect$1")
      expect(solidCode).toContain("setSlot as _$setSlot$1")
      const col = snapshotNode(tree.root.layoutChildren[0])
      expect(col.props.gap).toBe(10)
      expect(col.children[0].props.width).toBe(45)
      expect(col.children[0].props.height).toBe(17)
      expect(col.children[0].props.style).toEqual({ radius: 7 })
      expect(col.children[1].props.text).toBe("safe:60")
      expect(col.children[2].props.id).toBe("9")
      expect(col.children[2].props.width).toBe(1)
      expect(col.children[2].props.style).toEqual({ opacity: 0.2 })
      expect(col.children[3].props.width).toBe(15)

      ctrl.setN(12)
      ctrl.setM(4)
      ctrl.setR(6)
      const next = snapshotNode(tree.root.layoutChildren[0])
      expect(next.children[0].props.width).toBe(52)
      expect(next.children[0].props.style).toEqual({ radius: 14 })
      expect(next.children[1].props.text).toBe("safe:67")
      expect(next.children[2].props.id).toBe("12")
      expect(next.children[2].props.width).toBe(4)
      expect(next.children[2].props.style).toEqual({ opacity: 0.6 })
    } finally {
      tree.dispose()
    }
  })

  test("Invariant 3 (No False Static): ObjectMethod getters, computed keys, and shadowed rawColor are never frozen as static", () => {
    const code = compileSolidTsx(`
      import { Rect, createSignal, rawColor } from "@sunglint/ui"
      export function View(rawColor: (c: string) => string) {
        const [o] = createSignal(0.5)
        const [k] = createSignal("radius")
        return <>
          <Rect style={{ get opacity() { return o() } }} />
          <Rect style={{ [k()]: 4 }} />
          <Rect style={{ fill: rawColor("#112233") }} />
          <Rect style={{ fill: "surface" }} onClick={() => o()} />
        </>
      }
    `, "dynamic.tsx")!.code
    // Getter and computed key objects must route through bindProp, not static createHost seed.
    expect(code).toContain('_$bindProp(_el0, "style", () => ({ get opacity() { return o() } }))')
    expect(code).toContain('_$bindProp(_el1, "style", () => ({ [k()]: 4 }))')
    // Shadowed rawColor must bind dynamically.
    expect(code).toContain('_$bindSlot(_el2, 3, () => (rawColor("#112233")))')
    // Plain arrow callback and static style must stay static (no unnecessary bindProp/bindStyle).
    expect(code).toContain('_$createHost("rect", { style: { fill: "surface" }, onClick: () => o() })')
  })

  test("Invariant 3b (C1 Soundness): getters, mutated objects, pureReadOnly on getter props, impure helpers, and TDZ-ordered module consts preserve exact reactivity", () => {
    const source = `
      import { Col, For, Rect, Text, createSignal, rawColor } from "@sunglint/ui"

      function Child(props: { label: string; size: number }) {
        return <Col>
          <Text text={readLabel(props)} font={font(12)} color={PALETTE.fg} />
          <Rect width={impureWidth(props.size)} height={10} style={{ fill: PALETTE.bg }} />
        </Col>
      }

      const [scale, setScale] = createSignal(2)
      const PALETTE = { fg: rawColor("#111111"), bg: rawColor("#eeeeee") }
      const font = (n: number) => \`\${n}px system-ui\`
      const readLabel = (p: { label: string }) => p.label
      const impureWidth = (n: number) => n * scale()

      export default function App(p: { connect: (c: any) => void }) {
        const [msg, setMsg] = createSignal("hello")
        const [sz, setSz] = createSignal(10)
        const getterObj = { get text() { return msg() } }
        const mutatedObj: { text: string } = { text: "init" }
        mutatedObj.text = "mutated"
        const shadowFor = (props: { each: any[]; children: (item: any) => any }) => props.children({ get text() { return msg() } })
        p.connect({ setMsg, setSz, setScale })
        return <Col>
          <Child label={msg()} size={sz()} />
          <Text text={getterObj.text} />
          <Text text={mutatedObj.text} />
          {(() => {
            const For = shadowFor
            return <For each={[1]}>{item => <Text text={item.text} />}</For>
          })()}
          <For each={[{ label: "static-row" }]}>{item => <Text text={item.label} />}</For>
        </Col>
      }
    `
    let ctrl!: { setMsg: ui.Setter<string>; setSz: ui.Setter<number>; setScale: ui.Setter<number> }
    const { tree, code } = mountLive(source, { connect(c: typeof ctrl) { ctrl = c } })
    try {
      // Child is declared ABOVE PALETTE & font; lazy template init must avoid TDZ!
      expect(code).toContain("let _$t0;")
      const snap = () => snapshotNode(tree.root.layoutChildren[0])
      expect(snap().children[0].children[0].props.text).toBe("hello")
      expect(snap().children[0].children[0].props.font).toBe("12px system-ui")
      expect(snap().children[0].children[1].props.width).toBe(20)
      expect(snap().children[1].props.text).toBe("hello")
      expect(snap().children[2].props.text).toBe("mutated")
      expect(snap().children[3].props.text).toBe("hello")
      expect(snap().children[4].props.text).toBe("static-row")

      // Mutate signals: getterObj, pureReadOnly(props), impureWidth, and shadowed For MUST all update reactively!
      ctrl.setMsg("world")
      ctrl.setSz(15)
      ctrl.setScale(3)
      const next = snap()
      expect(next.children[0].children[0].props.text).toBe("world")
      expect(next.children[0].children[1].props.width).toBe(45)
      expect(next.children[1].props.text).toBe("world")
      expect(next.children[3].props.text).toBe("world")
      expect(next.children[4].props.text).toBe("static-row")
    } finally {
      tree.dispose()
    }
  })

  test("Invariant 3c (C2 Coalescing & Zero-Dep Elision): same-source bindings coalesce, disjoint signals never over-coalesce, and 0-dep bindings retain zero Owner computations", () => {
    const source = `
      import { Col, Rect, Text, createSignal, getOwner } from "@sunglint/ui"

      function StaticRow(props: { item: { title: string; detail: string; w: number }; report: (count: number) => void }) {
        const owner = getOwner()
        const beforeCount = owner?.children?.length ?? 0
        const view = <Col>
          <Text text={props.item.title} />
          <Text text={props.item.detail} />
          <Rect width={props.item.w} height={10} />
        </Col>
        props.report((owner?.children?.length ?? 0) - beforeCount)
        return view
      }

      export default function App(p: { connect: (c: any) => void }) {
        const [fast, setFast] = createSignal(10)
        const [slow, setSlow] = createSignal(0.5)
        let fastReads = 0
        let slowReads = 0
        let staticOwnerChildren = -1
        const readFast = () => { fastReads++; return fast() }
        const readSlow = () => { slowReads++; return slow() }
        p.connect({
          setFast, setSlow,
          stats: () => ({ fastReads, slowReads, staticOwnerChildren }),
        })
        const plainItem = { title: "Order #1", detail: "Shipped", w: 64 }
        return <Col>
          <StaticRow item={plainItem} report={n => { staticOwnerChildren = n }} />
          <Rect width={readFast()} height={readFast() * 2} style={{ opacity: readSlow() }} />
          <Rect width={fast()} height={fast() + 4} style={{ radius: slow() * 10 }} />
        </Col>
      }
    `
    let ctrl!: {
      setFast: ui.Setter<number>
      setSlow: ui.Setter<number>
      stats: () => { fastReads: number; slowReads: number; staticOwnerChildren: number }
    }
    const { tree, code } = mountLive(source, { connect(c: typeof ctrl) { ctrl = c } })
    try {
      // StaticRow's 3 `props.item.*` bindings coalesce into 1 `_$bindEffect`.
      expect(code).toContain("_$bindEffect(")
      // Runtime zero-dep elision: StaticRow received a plain non-getter `item`, so ZERO Computations attach to its Owner!
      expect(ctrl.stats().staticOwnerChildren).toBe(0)

      const rootCol = snapshotNode(tree.root.layoutChildren[0])
      expect(rootCol.children[0].children[0].props.text).toBe("Order #1")
      expect(rootCol.children[0].children[1].props.text).toBe("Shipped")
      expect(rootCol.children[0].children[2].props.width).toBe(64)
      expect(rootCol.children[1].props.width).toBe(10)
      expect(rootCol.children[1].props.height).toBe(20)
      expect(rootCol.children[1].props.style).toEqual({ opacity: 0.5 })

      const before = ctrl.stats()
      // Updating `fast` MUST NOT re-read `slow` (No Over-Coalescing I-C3).
      ctrl.setFast(25)
      const afterFast = ctrl.stats()
      expect(afterFast.fastReads).toBeGreaterThan(before.fastReads)
      expect(afterFast.slowReads).toBe(before.slowReads)

      // Updating `slow` MUST NOT re-read `fast` (No Over-Coalescing I-C3).
      ctrl.setSlow(0.8)
      const afterSlow = ctrl.stats()
      expect(afterSlow.slowReads).toBeGreaterThan(afterFast.slowReads)
      expect(afterSlow.fastReads).toBe(afterFast.fastReads)

      const updated = snapshotNode(tree.root.layoutChildren[0])
      expect(updated.children[1].props.width).toBe(25)
      expect(updated.children[1].props.height).toBe(50)
      expect(updated.children[1].props.style).toEqual({ opacity: 0.8 })
      expect(updated.children[2].props.width).toBe(25)
      expect(updated.children[2].props.height).toBe(29)
      expect(updated.children[2].props.style).toEqual({ radius: 8 })
    } finally {
      tree.dispose()
    }
  })

  test("Invariant 3d (C3 Closed-Component Soundness): exported, escaped, spread, mixed, opaque-nested-getter, and accessor props stay reactive", () => {
    const source = `
      import { Col, Row, Text, createSignal } from "@sunglint/ui"

      export function ExportedRow(props: { text: string }) {
        return <Text text={props.text} />
      }

      function EscapedRow(props: { text: string }) {
        return <Text text={props.text} />
      }

      function SpreadRow(props: { text: string }) {
        return <Text text={props.text} />
      }

      function MixedRow(props: { text: string }) {
        return <Text text={props.text} />
      }

      function DeepRow(props: { box: { label: string } }) {
        return <Text text={props.box.label} />
      }

      function FnRow(props: { read: () => string }) {
        return <Text text={props.read()} />
      }

      function PartialRow(props: { fixed: string; live: string }) {
        return <Row><Text text={props.fixed} /><Text text={props.live} /></Row>
      }

      export default function App(p: { connect: (c: any) => void }) {
        const [sig, setSig] = createSignal("v1")
        const Alias = EscapedRow
        const spreadObj = { get text() { return sig() } }
        const getterBox = { get label() { return sig() } }
        p.connect({ setSig })
        return <Col>
          <ExportedRow text="static-only-here" />
          <Alias text={sig()} />
          <SpreadRow {...spreadObj} />
          <MixedRow text="const" />
          <MixedRow text={sig()} />
          <DeepRow box={getterBox} />
          <FnRow read={sig} />
          <PartialRow fixed="id-1" live={sig()} />
        </Col>
      }
    `
    let ctrl!: { setSig: ui.Setter<string> }
    const { tree, code } = mountLive(source, { connect(c: typeof ctrl) { ctrl = c } })
    try {
      // ExportedRow must keep bindSlot because external callers may pass a getter.
      const exportedSlice = code.slice(code.indexOf("function ExportedRow"), code.indexOf("function EscapedRow"))
      expect(exportedSlice).toContain("_$bindSlot(")
      // PartialRow's `fixed` prop uses setSlot while `live` keeps bindSlot.
      const partialSlice = code.slice(code.indexOf("function PartialRow"), code.indexOf("function App"))
      expect(partialSlice).toContain('_$setSlot(')
      expect(partialSlice).toContain('_$bindSlot(')

      const readTexts = () => {
        const kids = snapshotNode(tree.root.layoutChildren[0]).children
        return [
          kids[1].props.text,
          kids[2].props.text,
          kids[3].props.text,
          kids[4].props.text,
          kids[5].props.text,
          kids[6].props.text,
          kids[7].children[0].props.text,
          kids[7].children[1].props.text,
        ]
      }
      expect(readTexts()).toEqual(["v1", "v1", "const", "v1", "v1", "v1", "id-1", "v1"])

      ctrl.setSig("v2")
      expect(readTexts()).toEqual(["v2", "v2", "const", "v2", "v2", "v2", "id-1", "v2"])
    } finally {
      tree.dispose()
    }
  })

  test("Invariant 3e (C4 Anchor Slots + Tailwind Split): interleaved dynamic/component children preserve exact order and Tailwind dark/style-subfield hosts hoist into _$template without mergeTwHostProps", async () => {
    const compiler = await getDefaultTailwindCompiler()
    const raw = `
      import { Col, Rect, Row, Show, Text, createSignal } from "@sunglint/ui"

      function Badge(props: { label: string }) {
        return <Text id="badge" text={props.label} />
      }

      export default function App(p: { connect: (c: any) => void }) {
        const [a, setA] = createSignal(false)
        const [b, setB] = createSignal(true)
        const [op, setOp] = createSignal(0.4)
        p.connect({ setA, setB, setOp })
        return (
          <Col class="p-4 gap-2 rounded-md bg-zinc-100 dark:bg-zinc-900">
            <Show when={a()}><Text id="lead" text="lead" /></Show>
            <Rect id="s1" width={10} height={10} class="rounded-md bg-surface" style={{ opacity: op() }} />
            {b() && <Text id="mid" text="mid" />}
            <Badge label="b" />
            <Rect id="s2" width={20} height={10} style={{ fill: "#112233" }} />
            <Show when={a()}><Text id="tail" text="tail" /></Show>
          </Col>
        )
      }
    `
    const pre = transformTailwindTsx(raw, { compiler, extension: "tsx" }) ?? raw
    // Both `bg-white dark:bg-zinc-900` (single varying field) and `class="rounded-md bg-card" style={{ opacity: op() }}`
    // must lower cleanly without `_mergeTwHostProps` or `createSpreadHost`!
    expect(pre).not.toContain("_mergeTwHostProps")
    const solid = compileSolidTsx(pre, "c4-anchors.tsx")!.code
    expect(solid).toContain("_$template(")
    expect(solid).not.toContain("_$createSpreadHost(")
    expect(solid).toContain("_$appendBefore(")

    const compiled = compileLiveTsx(raw, {
      sandbox: "strict",
      allowBareJsx: false,
      preTransform: s => transformTailwindTsx(s, { compiler, extension: "tsx" }),
    })
    if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join("\n"))
    const evaluated = compiled.evaluate(resolver)
    if (!evaluated.ok) throw new Error(evaluated.diagnostic.message)

    let ctrl!: { setA: ui.Setter<boolean>; setB: ui.Setter<boolean>; setOp: ui.Setter<number> }
    const tree = new FineTree()
    try {
      tree.mount(() => createComponent(evaluated.component as (p: Record<string, unknown>) => ui.Child, {
        connect(c: typeof ctrl) { ctrl = c },
      }))
      const ids = () => tree.root.layoutChildren[0].layoutChildren.map(n => n.spec.props.id)
      const s1Opacity = () => {
        const s1 = tree.root.layoutChildren[0].layoutChildren.find(n => n.spec.props.id === "s1")!
        return (s1.spec.props as { style?: { opacity?: number; radius?: number } }).style
      }
      expect(ids()).toEqual(["s1", "mid", "badge", "s2"])
      expect(s1Opacity()).toMatchObject({ radius: 6, opacity: 0.4 })

      ctrl.setA(true)
      ctrl.setOp(0.9)
      expect(ids()).toEqual(["lead", "s1", "mid", "badge", "s2", "tail"])
      expect(s1Opacity()).toMatchObject({ radius: 6, opacity: 0.9 })

      ctrl.setB(false)
      expect(ids()).toEqual(["lead", "s1", "badge", "s2", "tail"])

      ctrl.setA(false)
      expect(ids()).toEqual(["s1", "badge", "s2"])

      ctrl.setA(true)
      ctrl.setB(true)
      expect(ids()).toEqual(["lead", "s1", "mid", "badge", "s2", "tail"])
    } finally {
      tree.dispose()
    }
  })

  test("Invariant 3f (C5 Integer Slots & Zero-Alloc Nested Object Flattening): padding/border/hover/radius reuse node-private objects across ticks and match spread reference", () => {
    const source = `
      import { Col, Rect, Row, Text, createSignal, rawColor } from "@sunglint/ui"

      export default function App(p: { connect: (c: any) => void }) {
        const [pad, setPad] = createSignal(24)
        const [accent, setAccent] = createSignal(rawColor("#3b82f6"))
        const [rad, setRad] = createSignal(8)
        p.connect({ setPad, setAccent, setRad })
        return (
          <Row
            padding={{ left: 24, right: pad() }}
            style={{
              borderBottom: { width: 1, color: accent() },
              hover: { fill: accent(), opacity: 0.9 },
              radius: { topLeft: rad(), bottomRight: rad() },
            }}
          >
            <Text color={accent()} text={\`pad=\${pad()}\`} />
            <Rect width={pad()} height={12} opacity={rad() / 16} style={{ fill: accent(), hover: { fill: accent(), transform: { scale: 1.05 } } }} />
          </Row>
        )
      }
    `
    let ctrl!: { setPad: ui.Setter<number>; setAccent: ui.Setter<ui.RawColor>; setRad: ui.Setter<number> }
    const { tree, code } = mountLive(source, { connect(c: typeof ctrl) { ctrl = c } })
    try {
      // Flattened setters emitted instead of allocating `{ ... }` objects inside reactive closures!
      expect(code).toContain("_$setPaddingEdges(")
      expect(code).toContain("_$setBorderEdge(")
      expect(code).toContain("_$setStateStyle(")
      expect(code).toContain("_$setCornerRadius(")
      expect(code).toContain("_$setSlot(")
      // Complex hover with `transform` falls back cleanly to `setHostStyle` without dropping `transform`.
      expect(code).toContain("transform: { scale: 1.05 }")

      const row = tree.root.layoutChildren[0]
      const rowProps = row.spec.props as {
        padding?: { left?: number; right?: number }
        style?: {
          borderBottom?: { width?: number; color?: string }
          hover?: { fill?: string; opacity?: number }
          radius?: { topLeft?: number; bottomRight?: number }
        }
      }
      const padRef = rowProps.padding
      const borderRef = rowProps.style?.borderBottom
      const hoverRef = rowProps.style?.hover
      const radRef = rowProps.style?.radius
      expect(padRef).toEqual({ left: 24, right: 24 })
      expect(row.padding).toEqual({ left: 24, top: 0, horizontal: 48, vertical: 0 })
      expect(borderRef).toEqual({ width: 1, color: "#3b82f6" })
      expect(hoverRef).toEqual({ fill: "#3b82f6", opacity: 0.9 })
      expect(radRef).toEqual({ topLeft: 8, bottomRight: 8 })

      // Mutate signals and verify ZERO wrapper object re-allocations (in-place reuse of node-private objects)!
      ctrl.setPad(40)
      ctrl.setAccent(ui.rawColor("#ef4444"))
      ctrl.setRad(12)
      expect(rowProps.padding).toBe(padRef)
      expect(rowProps.style?.borderBottom).toBe(borderRef)
      expect(rowProps.style?.hover).toBe(hoverRef)
      expect(rowProps.style?.radius).toBe(radRef)
      expect(rowProps.padding).toEqual({ left: 24, right: 40 })
      expect(row.padding).toEqual({ left: 24, top: 0, horizontal: 64, vertical: 0 })
      expect(rowProps.style?.borderBottom).toEqual({ width: 1, color: "#ef4444" })
      expect(rowProps.style?.hover).toEqual({ fill: "#ef4444", opacity: 0.9 })
      expect(rowProps.style?.radius).toEqual({ topLeft: 12, bottomRight: 12 })

      const [label, rect] = row.layoutChildren
      expect(snapshotNode(label).props).toMatchObject({ color: "#ef4444", text: "pad=40" })
      expect(snapshotNode(rect).props).toMatchObject({
        width: 40,
        opacity: 0.75,
        style: { fill: "#ef4444", hover: { fill: "#ef4444", transform: { scale: 1.05 } } },
      })
    } finally {
      tree.dispose()
    }
  })

  test("Invariant 4 (Differential Equivalence): compiled host lowering matches zero-optimization spread/getter lowering across seeded trees", () => {
    const rand = random(424242)
    const pick = <T,>(arr: readonly T[]) => arr[Math.floor(rand() * arr.length)]

    // For every generated JSX tree, build two versions:
    // 1. Optimized: direct JSX host lowering (static split, per-field bindStyle, bindProp, KeyedReads, append/insert)
    // 2. Reference: spread-forced host lowering (`{...{}}` disables static/bindProp/bindStyle/KeyedReads optimizations
    //    and routes all attributes through `mergeProps` + `createSpreadHost`)
    for (let seed = 0; seed < 32; seed++) {
      const attrsFor = (spreadPrefix: string) => {
        const count = 1 + Math.floor(rand() * 4)
        const names = ["width", "height", "gap", "opacity"] as const
        const parts: string[] = spreadPrefix ? [spreadPrefix] : []
        for (let i = 0; i < count; i++) {
          const name = pick(names)
          const value = pick([
            `${1 + Math.floor(rand() * 5) * 10}`,
            `a()`,
            `b() + 1`,
            `sel() === ${Math.floor(rand() * 3)} ? 24 : 12`,
          ])
          parts.push(`${name}={${value}}`)
        }
        const styleParts: string[] = []
        const styleCount = 1 + Math.floor(rand() * 3)
        for (let i = 0; i < styleCount; i++) {
          const key = pick(["radius", "opacity", "fill"] as const)
          const val = key === "fill"
            ? pick(['"surface"', 'sel() === 1 ? "accent" : "surface"'])
            : pick(["4", "0.5", "a() / 100"])
          styleParts.push(`${key}: ${val}`)
        }
        parts.push(`style={{ ${styleParts.join(", ")} }}`)
        return parts.join(" ")
      }

      // Freeze one random spec so both optimized and reference compile the exact same element structure.
      const r1 = attrsFor("")
      const r2 = attrsFor("")
      const showCond = pick(["flag()", "sel() === 2", "!flag()"])
      const makeSource = (forceSpread: boolean) => {
        const sp = forceSpread ? "{...{}} " : ""
        return `
          import { Col, Row, Rect, Text, Paragraph, createSignal } from "@sunglint/ui"
          export default function App(p: { connect: (c: any) => void }) {
            const [a, setA] = createSignal(10)
            const [b, setB] = createSignal(20)
            const [sel, setSel] = createSignal(0)
            const [flag, setFlag] = createSignal(true)
            p.connect({ setA, setB, setSel, setFlag })
            return (
              <Col ${sp}gap={a()}>
                <Rect ${sp}${r1} />
                <Row ${sp}${r2}>
                  <Text ${sp}>Count {a()} / {b()}</Text>
                  {${showCond} ? <Rect ${sp}width={b()} /> : null}
                </Row>
                <Paragraph ${sp}>Hi <Text color={flag() ? "accent" : "text"}>{sel() === 1 ? "One" : "Other"}</Text>!</Paragraph>
              </Col>
            )
          }
        `
      }

      type Ctrl = { setA: ui.Setter<number>; setB: ui.Setter<number>; setSel: ui.Setter<number>; setFlag: ui.Setter<boolean> }
      let optCtrl!: Ctrl, refCtrl!: Ctrl
      const opt = mountLive(makeSource(false), { connect(c: Ctrl) { optCtrl = c } })
      const ref = mountLive(makeSource(true), { connect(c: Ctrl) { refCtrl = c } })
      try {
        expect(snapshotNode(opt.tree.root), `seed ${seed} mount`).toEqual(snapshotNode(ref.tree.root))
        for (let step = 0; step < 6; step++) {
          const nextA = (step + 1) * 15
          const nextB = (step + 2) * 7
          const nextSel = step % 3
          const nextFlag = step % 2 === 0
          ui.batch(() => {
            optCtrl.setA(nextA); optCtrl.setB(nextB); optCtrl.setSel(nextSel); optCtrl.setFlag(nextFlag)
            refCtrl.setA(nextA); refCtrl.setB(nextB); refCtrl.setSel(nextSel); refCtrl.setFlag(nextFlag)
          })
          expect(snapshotNode(opt.tree.root), `seed ${seed} step ${step}`).toEqual(snapshotNode(ref.tree.root))
        }
      } finally {
        opt.tree.dispose()
        ref.tree.dispose()
      }
    }
  })

  test("Invariant 5 (Cross-Pipeline Composition): Tailwind pre-transform + Solid compiler preserves class/style merge and dark mode reactivity", async () => {
    const twCompiler = await getDefaultTailwindCompiler()
    const source = `
      import { Col, Rect, Text, ThemeContext, createSignal, fallbackTheme, signal } from "@sunglint/ui"
      export default function App(p: { connect: (c: any) => void }) {
        const [active, setActive] = createSignal(0)
        const theme = signal({ ...fallbackTheme, mode: "light" as "light" | "dark" })
        p.connect({ setActive, setMode: (m: "light" | "dark") => theme.set({ ...fallbackTheme, mode: m }) })
        return (
          <ThemeContext.Provider value={theme}>
            <Col class="gap-2 p-2">
              {[0, 1, 2].map(i => (
                <Rect
                  class={active() === i ? "bg-accent dark:bg-s2 rounded-md" : "bg-s1 dark:bg-s3 rounded-sm"}
                  style={{ opacity: active() === i ? 1 : 0.6 }}
                />
              ))}
              <Text class="text-sm font-medium text-text">Label</Text>
            </Col>
          </ThemeContext.Provider>
        )
      }
    `
    const compiled = compileLiveTsx(source, {
      preTransform: (src, file) => transformTailwindTsx(src, { compiler: twCompiler, filename: file }),
      allowedImports: ["@sunglint/ui"],
      sandbox: "strict",
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join("\n"))
    const evaluated = compiled.evaluate(resolver)
    expect(evaluated.ok).toBe(true)
    if (!evaluated.ok) throw new Error(evaluated.diagnostic.message)

    let ctrl!: { setActive: ui.Setter<number>; setMode: (m: "light" | "dark") => void }
    const tree = new FineTree()
    try {
      tree.mount(() => createComponent(evaluated.component as (p: Record<string, unknown>) => ui.Child, {
        connect(c: typeof ctrl) { ctrl = c },
      }))
      const col = () => snapshotNode(tree.root.layoutChildren[0])
      const rectStyles = () => col().children.slice(0, 3).map(n => n.props.style as Record<string, unknown>)
      expect(rectStyles().map(s => [s.fill, s.opacity])).toEqual([["accent", 1], ["s1", 0.6], ["s1", 0.6]])
      ctrl.setActive(2)
      expect(rectStyles().map(s => [s.fill, s.opacity])).toEqual([["s1", 0.6], ["s1", 0.6], ["accent", 1]])
      ctrl.setMode("dark")
      expect(rectStyles().map(s => [s.fill, s.opacity])).toEqual([["s3", 0.6], ["s3", 0.6], ["s2", 1]])
    } finally {
      tree.dispose()
    }
  })

  test("Invariant 6 (TS Erasure Equivalence): compileLiveTsx matches Bun.Transpiler runtime output across TS constructs", () => {
    const tsPrograms = [
      `
        type Pair<A, B> = readonly [A, B]
        interface Box<T> { value: T }
        const wrap = <T,>(value: T): Box<T> => ({ value })
        export const out = ((wrap<number>(21).value as unknown as number)! * 2) satisfies number
      `,
      `
        interface Named { readonly label: string }
        abstract class Base {
          public abstract tag(): string
        }
        class Item extends Base implements Named {
          public readonly label: string
          private count!: number
          constructor(label: string, initial?: number) {
            super()
            this.label = label
            this.count = initial ?? 3
          }
          public tag(this: Item, suffix?: string): string {
            return \`\${this.label}:\${this.count}\${suffix ?? ""}\`
          }
        }
        export const out = new Item("sunglint").tag("!")
      `,
      `
        const id = <T,>(x: T): T => x
        const numId = id<number>
        const fn = (a?: number, { x = 1 }: { x?: number } = {}): number => (a ?? 0) + x
        export const out = numId(fn(undefined, { x: 9 })) + numId(fn(4))
      `,
    ]
    const transpiler = new Bun.Transpiler({ loader: "tsx" })
    for (const [idx, src] of tsPrograms.entries()) {
      const live = compileLiveTsx(src, { allowBareJsx: false, sandbox: "strict" })
      expect(live.ok, `program ${idx}`).toBe(true)
      if (!live.ok) throw new Error(live.diagnostics.map(d => d.message).join("\n"))
      const liveEval = live.evaluate(resolver)
      expect(liveEval.ok, `program ${idx}`).toBe(true)
      if (!liveEval.ok) throw new Error(liveEval.diagnostic.message)

      const bunJs = transpiler.transformSync(src).replace(/export\s+const\s+out\s*=/, "return ")
      const bunOut = new Function(`"use strict";\n${bunJs}`)()
      expect(liveEval.exports.out, `program ${idx}`).toEqual(bunOut)
    }
  })

  test("Invariant 7 (Strict Sandbox Guardrails): blocks destructuring, template-key, prototype-reflection, and harness escapes", () => {
    const escapes = [
      // Destructuring prototype escape
      `const { constructor: F } = () => {}; export const x = F("return 1")()`,
      `const { ["constructor"]: F } = () => {}; export const x = F("return 1")()`,
      "const { [`constructor`]: F } = () => {}; export const x = F('return 1')()",
      `const { __proto__: p } = {}; export const x = p`,
      // Template-literal member escape
      "export const x = ({})[`constructor`]",
      "export const x = ({})[`__proto__`]",
      "export const x = ({})?.[`prototype`]",
      // Prototype reflection gadgets
      `export const x = Object.getPrototypeOf(() => {})`,
      `export const x = Object.setPrototypeOf({}, null)`,
      `export const x = ({}).__defineGetter__`,
      `export const x = ({}).__lookupGetter__`,
      // Internal harness bypass attempt
      `export const x = __sunglint_import("node:fs")`,
      `__sunglint_exports.hacked = true`,
      // Legacy forbidden globals & statements
      `export const x = globalThis`,
      `export const x = Function("return 1")()`,
      `export const x = eval("1")`,
    ]
    for (const snippet of escapes) {
      const res = compileLiveTsx(snippet, { sandbox: "strict", allowBareJsx: false })
      expect(res.ok, snippet).toBe(false)
      if (!res.ok) expect(res.diagnostics[0].stage, snippet).toBe("sandbox")
    }

    // Legitimate Object utilities and local variable names must remain permitted.
    const allowed = `
      const data = { a: 1, b: 2 }
      const merged = Object.assign({}, data, { c: 3 })
      export const keys = Object.keys(merged)
      export const entries = Object.entries(merged)
    `
    const ok = compileLiveTsx(allowed, { sandbox: "strict", allowBareJsx: false })
    expect(ok.ok).toBe(true)
  })

  test("Invariant 8 (Direct component calls): props keep splitProps/mergeProps/mountHost/in and reassigned let, generated names stay apart, and a throw restores tracking", () => {
    const source = `
      import { Col, Rect, Row, Text, createRenderEffect, createSignal, mergeProps, splitProps } from "@sunglint/ui"

      const _u0 = 11

      function HostForwarder(props: { label: string; width: number; height: number; as: typeof Rect }) {
        const [own, rest] = splitProps(props, ["label", "as"])
        const merged = mergeProps({ width: 1 }, rest)
        const hasWidth = "width" in props && "width" in rest && "width" in merged
        const Tag = own.as
        return (
          <Col>
            <Text text={\`\${own.label}:\${hasWidth ? "yes" : "no"}\`} />
            <Tag {...merged} />
          </Col>
        )
      }

      function ThrowingChild(props: { fail: boolean; value: number }) {
        if (props.fail) throw new Error("boom")
        return <Text text={String(props.value)} />
      }

      export default function App(p: { connect: (c: any) => void }) {
        const [w, setW] = createSignal(40)
        const [h, setH] = createSignal(12)
        const [label, setLabel] = createSignal("init")
        const [tick, setTick] = createSignal(0)
        let mutableVal = 1
        let effectRuns = 0
        let lastTracked = -1
        p.connect({
          setW,
          setH,
          setLabel,
          setTick,
          bumpMutable: () => { mutableVal += 10 },
          getEffectRuns: () => effectRuns,
          getLastTracked: () => lastTracked,
        })

        createRenderEffect(() => {
          effectRuns++
          try {
            // Throwing inside a direct untracked component call MUST restore the outer effect's activeObserver!
            void (<ThrowingChild fail={true} value={w()} />)
          } catch {}
          // This read MUST still be tracked by the outer createEffect!
          lastTracked = tick() + _u0
        })

        const A = <HostForwarder label={\`\${label()}-\${mutableVal}\`} width={w()} height={h()} as={Rect} />
        const B = <HostForwarder label={\`\${label()}-\${mutableVal + 1}\`} width={w() + 5} height={h() + 2} as={Rect} />
        return <Row>{A}{B}</Row>
      }
    `
    const rawCompiled = compileSolidTsx(source, "aot-invariants.tsx")!.code
    expect(rawCompiled).not.toContain("_$createComponent(")
    expect(rawCompiled).toContain("_$enterUntracked()")
    expect(rawCompiled).toContain("_$exitUntracked(")

    let ctrl!: {
      setW: ui.Setter<number>
      setH: ui.Setter<number>
      setLabel: ui.Setter<string>
      setTick: ui.Setter<number>
      bumpMutable: () => void
      getEffectRuns: () => number
      getLastTracked: () => number
    }
    const { tree } = mountLive(source, { connect(c: typeof ctrl) { ctrl = c } })
    try {
      const readPair = () => {
        const row = tree.root.layoutChildren[0]
        return row.layoutChildren.map(col => ({
          text: snapshotNode(col.layoutChildren[0]).props.text,
          rect: snapshotNode(col.layoutChildren[1]).props,
        }))
      }
      expect(readPair()).toEqual([
        { text: "init-1:yes", rect: { width: 40, height: 12 } },
        { text: "init-2:yes", rect: { width: 45, height: 14 } },
      ])
      // Outer createEffect must still be subscribed to `tick` after the caught throw inside <ThrowingChild>.
      expect(ctrl.getEffectRuns()).toBe(1)
      expect(ctrl.getLastTracked()).toBe(11)
      ctrl.setTick(5)
      expect(ctrl.getEffectRuns()).toBe(2)
      expect(ctrl.getLastTracked()).toBe(16)

      // Live updates through splitProps + mergeProps + mountHost + reassigned `let` capture.
      ctrl.bumpMutable()
      ctrl.setW(80)
      ctrl.setH(20)
      ctrl.setLabel("next")
      expect(readPair()).toEqual([
        { text: "next-11:yes", rect: { width: 80, height: 20 } },
        { text: "next-12:yes", rect: { width: 85, height: 22 } },
      ])
      // Changing w() inside ThrowingChild was untracked, so outer effect must NOT re-run for w()!
      expect(ctrl.getEffectRuns()).toBe(2)
    } finally {
      tree.dispose()
    }
  })

  test("Invariant 9 (createTwHost Seed Isolation): updating dynamic Tailwind props never aliases or wipes disjoint bindProp keys", async () => {
    const twCompiler = await getDefaultTailwindCompiler()
    const source = `
      import { Col, Row, createSignal } from "@sunglint/ui"

      export default function App(p: { connect: (c: any) => void }) {
        const [pad, setPad] = createSignal(4)
        const [active, setActive] = createSignal(false)
        const [role, setRole] = createSignal("legend-top")
        const [id, setId] = createSignal("node-a")
        p.connect({ setPad, setActive, setRole, setId })
        return <Col>
          {/* No staticProps: seed must still be isolated from createTwHost previous snapshot */}
          <Row
            layoutRole={role()}
            id={id()}
            wrap
            padding={{ left: pad(), right: pad() }}
            class={active() ? "gap-3 bg-accent" : "gap-1 bg-s1"}
          />
          {/* With staticProps + disjoint bindProp */}
          <Row
            layoutRole="header"
            id={id()}
            padding={{ left: pad(), right: 0 }}
            class={active() ? "gap-2 bg-accent" : ""}
          />
        </Col>
      }
    `
    const twCode = transformTailwindTsx(source, { compiler: twCompiler, filename: "tw-host-seed-isolation.tsx" }) ?? source
    const rawCompiled = compileSolidTsx(twCode, "tw-host-seed-isolation.tsx")!.code
    expect(rawCompiled).toContain("_$createTwHost(")
    expect(rawCompiled).not.toContain("_$createSpreadHost(")

    const compiled = compileLiveTsx(source, {
      preTransform: (src, file) => transformTailwindTsx(src, { compiler: twCompiler, filename: file }),
      allowedImports: ["@sunglint/ui"],
      sandbox: "strict",
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join("\n"))
    const evaluated = compiled.evaluate(resolver)
    expect(evaluated.ok).toBe(true)
    if (!evaluated.ok) throw new Error(evaluated.diagnostic.message)

    let ctrl!: {
      setPad: ui.Setter<number>
      setActive: ui.Setter<boolean>
      setRole: ui.Setter<string>
      setId: ui.Setter<string>
    }
    const tree = new FineTree()
    try {
      tree.mount(() => createComponent(evaluated.component as (p: Record<string, unknown>) => ui.Child, {
        connect(c: typeof ctrl) { ctrl = c },
      }))
      const readRows = () => tree.root.layoutChildren[0].layoutChildren.map(n => snapshotNode(n).props)
      const check = (pad: number, active: boolean, role: string, id: string) => {
        const [a, b] = readRows()
        expect(a.layoutRole).toBe(role)
        expect(a.id).toBe(id)
        expect(a.wrap).toBe(true)
        expect(a.padding).toEqual({ left: pad, right: pad })
        expect(a.gap).toBe(active ? 12 : 4)
        expect(b.layoutRole).toBe("header")
        expect(b.id).toBe(id)
        expect(b.padding).toEqual({ left: pad, right: 0 })
        expect(b.gap).toBe(active ? 8 : undefined)
      }

      check(4, false, "legend-top", "node-a")
      // Deterministically fuzz 24 interleaved updates across Tailwind inputs and disjoint bound props.
      let rng = 0x517cc1b7
      const nextInt = (max: number) => {
        rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
        return rng % max
      }
      let pad = 4, active = false, role = "legend-top", id = "node-a"
      const roles = ["legend-top", "legend-bottom", "x-axis-bottom"]
      for (let step = 0; step < 24; step++) {
        const op = nextInt(4)
        if (op === 0) { pad = nextInt(48); ctrl.setPad(pad) }
        else if (op === 1) { active = !active; ctrl.setActive(active) }
        else if (op === 2) { role = roles[nextInt(roles.length)]; ctrl.setRole(role) }
        else { id = `node-${step}`; ctrl.setId(id) }
        check(pad, active, role, id)
      }
    } finally {
      tree.dispose()
    }
  })

  test("Invariant 10 (Plain props): a component can enumerate, copy and destructure its props, and reads stay lazy", () => {
    const source = `
      import { Text, createSignal } from "@sunglint/ui"
      function Probe(props: any) {
        props.sink("lazy", props.log.length)
        const { label, ...rest } = props
        props.sink("keys", Object.keys(props))
        props.sink("spread", { ...props })
        props.sink("assign", Object.assign({}, props))
        props.sink("rest", rest)
        props.sink("entries", Object.fromEntries(Object.entries(props)))
        const forwarded = { ...props, id: "copy" }
        return <Text id={forwarded.id} text={forwarded.text} />
      }
      export default function App(p: { sink: (name: string, value: unknown) => void }) {
        const [n] = createSignal(7)
        const log: string[] = []
        const read = () => { log.push("read"); return n() }
        return <Probe sink={p.sink} log={log} label="static" count={read()} text={"n" + n()} />
      }
    `
    const seen: Record<string, any> = {}
    const { tree } = mountLive(source, { sink: (name: string, value: unknown) => { seen[name] = value } })
    try {
      const names = ["sink", "log", "label", "count", "text"]
      expect(seen.lazy).toBe(0)
      expect(seen.keys).toEqual(names)
      for (const copy of ["spread", "assign", "entries"]) {
        expect(Object.keys(seen[copy]), copy).toEqual(names)
        expect(seen[copy], copy).toMatchObject({ label: "static", count: 7, text: "n7" })
      }
      expect(Object.keys(seen.rest)).toEqual(names.filter(name => name !== "label"))
      expect(seen.rest).toMatchObject({ count: 7, text: "n7" })
      expect(snapshotNode(tree.root.layoutChildren[0]).props).toMatchObject({ id: "copy", text: "n7" })
    } finally {
      tree.dispose()
    }
  })
})
