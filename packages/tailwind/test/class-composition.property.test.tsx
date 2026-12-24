/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import { Col, Image, Rect, Text, createSignal, type ClassValue } from "@sunglint/ui"
import { FineTree, type HostNode } from "@sunglint/ui/host"
import { cn, cva, resolveClassProps } from "@sunglint/tailwind"
import { getDefaultTailwindCompiler, prepareTailwindCompiler, transformTailwindTsx } from "../src/browser"

const compiler = await getDefaultTailwindCompiler()
const props = (node: HostNode) => node.spec.props as Record<string, any>

test("all bracketings of effect changes agree with a sequential reset model, including unnamed modifiers and backdrop-blur-*", async () => {
  const customCompiler = await prepareTailwindCompiler({
    themeCss: `
@theme static { --theme-base: zinc; --theme-accent: blue; }
@utility backdrop-lens { --sunglint-backdrop: "lens"; --sunglint-effect-zoom: 1.5; }
`,
  })
  const patches = [
    "backdrop-glass backdrop-spot-x-[0.25]", "backdrop-glass", "backdrop-lens", "backdrop-blur-[2px]", "backdrop-rim-50",
  ].map(text => ({ __sunglintTw: true as const, ...customCompiler.componentStyle(text) }))
  type Spec = { name?: string; params?: Record<string, unknown> }
  function reference(sequence: typeof patches): Spec {
    const state: Spec = {}
    for (const atom of sequence) {
      const next = atom.box!.style!.backdropEffect!
      if (next.name) {
        if (state.name && next.name !== state.name) delete state.params
        state.name = next.name
      }
      if (next.params) Object.assign(state.params ??= {}, next.params)
    }
    if (!state.name && state.params?.blur !== undefined) state.name = "blur"
    return state
  }
  for (const a of patches) for (const b of patches) for (const c of patches) {
    const expected = reference([a, b, c])
    const recipe = cva(b, { variants: { on: { true: c } } })
    for (const value of [cn(a, b, c), cn(cn(a, b), c), cn(a, cn(b, c)), [a, [b, c]], cn(a, recipe({ on: true }))]) {
      expect((resolveClassProps(value).style as any).backdropEffect).toEqual(expected)
    }
  }
})

test("a paint reset is observable even if a later patch restores the original name, including state overrides", () => {
  for (const key of ["root", "hover", "groupHover"]) {
    const atom = (value: object) => ({ __sunglintTw: true as const, box: key === "root" ? { style: value } :
      key === "hover" ? { style: { hover: value } } : { groupHover: value } })
    const paint = atom({ paintEffect: { name: "paper", params: { grain: 1 } } })
    const restart = atom({ paintEffect: { name: "paper" } })
    for (const reset of [atom({ fill: "accent" }), atom({ paintEffect: { name: "other" } })]) {
      const expected = resolveClassProps(restart)
      for (const value of [cn(paint, reset, restart), cn(paint, cn(reset, restart)), cn(cn(paint, reset), restart)]) {
        expect(resolveClassProps(value)).toEqual(expected)
      }
    }
  }
})

test("composition only evaluates the selected channel, once per occurrence, without mutating input", () => {
  const calls: string[] = []
  const first = Object.freeze({ __sunglintTw: true as const,
    box: () => { calls.push("box"); return Object.freeze({ paddingX: 8 }) },
    text: () => { calls.push("text"); return { color: "accent" } },
  })
  const last = { __sunglintTw: true as const, box: { padding: { left: 4 } }, text: { __font: { weight: 600 } } }
  const value = cn([false, first], cn(null, first, last))
  expect(calls).toEqual([])
  expect(resolveClassProps(value)).toEqual({ padding: { left: 4, right: 8 } })
  expect(calls).toEqual(["box", "box"])
  expect(resolveClassProps(value, "text")).toEqual({ color: "accent", font: "600 14px system-ui, sans-serif" })
  expect(calls).toEqual(["box", "box", "text", "text"])
  expect(cn(false, undefined, null, [])).toBeUndefined()
  expect(cn([first])).toBe(first)
  const uncompiled: string = "unknown-runtime-string"
  expect(() => cn(first, [uncompiled])).toThrow("Uncompiled Tailwind")
  let nested: ClassValue = first
  for (let i = 0; i < 16_384; i++) nested = cn(nested, last)
  expect(resolveClassProps(nested).padding).toEqual({ left: 4, right: 8 })
  expect(calls.at(-1)).toBe("box")
})

test("nested conditions preserve truth tables, short-circuit reads, argument boundaries and subscriptions", () => {
  const [guard, setGuard] = createSignal(false)
  const [left, setLeft] = createSignal(false)
  const [right, setRight] = createSignal(false)
  let reads = 0
  const observe = (value: boolean) => { reads++; return value }
  const tree = new FineTree()
  try {
    tree.mount(() => [
      <Rect class={(guard() ? observe(left()) : observe(right())) ? "bg-accent" : "bg-s1"} />,
      <Rect class={cn((guard() || left()) && "bg-accent", right() && "bg-s1")} />,
      <Rect class={cn((guard(), left() ? "bg-accent" : "bg-s1"), ...[right() && "rounded-md"])} />,
      <Rect class={[(guard() ? (left() && "bg-accent") : null) ?? "bg-s1"]} />,
      <Rect class={cn((guard() ? "" : undefined) ?? "bg-s1")} />,
      <Rect class={cn(guard() ? cn("bg-accent", left() && "rounded-sm") : cn("bg-s1"))} />,
    ])
    for (const mask of [0, 1, 2, 3, 4, 5, 6, 7, 0]) {
      const a = Boolean(mask & 4), b = Boolean(mask & 2), c = Boolean(mask & 1)
      setGuard(a)
      setLeft(b)
      setRight(c)
      expect(tree.root.children.map(node => props(node).style?.fill)).toEqual([
        (a ? b : c) ? "accent" : "s1", c ? "s1" : a || b ? "accent" : undefined,
        b ? "accent" : "s1", a ? b ? "accent" : undefined : "s1", a ? undefined : "s1", a ? "accent" : "s1",
      ])
      expect(props(tree.root.children[2]).style.radius).toBe(c ? 6 : undefined)
      const before = reads
      const inactive = a ? setRight : setLeft
      inactive(v => !v)
      inactive(v => !v)
      expect(reads).toBe(before)
      const active = a ? setLeft : setRight
      active(v => !v)
      active(v => !v)
      expect(reads).toBe(before + 2)
    }
  } finally { tree.dispose() }
})

test("static host, classList and cn defer font, shadow and timing defaults until all fields have arrived", () => {
  const [active, setActive] = createSignal(false)
  const tree = new FineTree()
  try {
    tree.mount(() => [
      <Text class="text-lg font-mono" classList={{ "font-bold": active() }}>label</Text>,
      <Text class={cn("text-lg font-mono", active() && "font-bold")}>label</Text>,
      <Rect class="transition-colors shadow-sm" classList={{ "duration-300 shadow-accent/30": active() }} />,
      <Rect class={cn("transition-colors shadow-sm", active() && "duration-300 shadow-accent/30")} />,
      <Col paddingX={10} class="pl-1 border-2" style={{ border: { color: "accent" } }} />,
      <Col paddingX={10} class={cn("pl-1 border-2")} style={{ border: { color: "accent" } }} />,
      <Rect class="backdrop-glass backdrop-spot-x-[0.25]" classList={{ "backdrop-blur-[2px]": active() }} className="backdrop-rim-50" />,
    ])
    const [label, reference, rect, other, box, otherBox, layer] = tree.root.children.map(props)
    for (const state of [false, true, false]) {
      setActive(state)
      expect(label.font).toBe(reference.font)
      expect(label.font).toContain(state ? "700 18px" : "400 18px")
      expect(rect.transition).toEqual(other.transition)
      expect(rect.transition.colors.durationMs).toBe(state ? 300 : 150)
      expect(rect.style).toEqual(other.style)
      expect(box.style).toEqual(otherBox.style)
      expect(box.style.border).toEqual({ width: 2, color: "accent" })
      expect(box.padding).toEqual(otherBox.padding)
      expect(layer.style.backdropEffect).toEqual({
        name: "glass",
        params: {
          blur: state ? 2 : 5,
          refraction: 18,
          vibrancy: 1.38,
          rim: 0.5,
          tint: "glassTint",
          spotX: 0.25,
        },
      })
    }
  } finally { tree.dispose() }
})

test("known literals fold without a runtime helper, and local functions keep their own arguments", () => {
  const code = transformTailwindTsx(`
    import { Rect } from "@sunglint/ui"
    import { cn as join } from "@sunglint/tailwind"
    export const Layer = () => <Rect class={join("backdrop-glass backdrop-spot-x-[0.25]", join("backdrop-blur-[2px]", ["backdrop-rim-50"]))} />
    export const Tile = () => <Rect class="border-2" style={{ border: { color: "accent" } }} />
    export const Scoped = (cn) => <Local class={cn("not-a-tailwind-class")} />
  `)
  expect(code).not.toContain("mergeTwHostProps")
  expect(code).toContain('"backdropEffect":{"name":"glass"')
  expect(code).toContain('"blur":2')
  expect(code).toContain('"rim":0.5')
  expect(code).toContain('"spotX":0.25')
  expect(code).toContain('"border":{"width":2,"color":"accent"}')
  expect(code).toContain('cn("not-a-tailwind-class")')
})

test("independent shadow layers commute across partitions and clear only the requested channel", () => {
  const fields = ["shadow-md", "inset-shadow-sm", "shadow-accent/30", "inset-shadow-danger/30"]
  for (const prefix of ["", "hover:", "group-hover:"]) {
    const parts = fields.map(item => prefix + item)
    const expected = compiler.style("rect", parts.join(" "))
    const token = (text: string) => ({ __sunglintTw: true as const, ...compiler.componentStyle(text) })
    function permutations(remaining: string[], order: string[] = []): void {
      if (!remaining.length) {
        expect(resolveClassProps(cn(order.map(token)))).toEqual(expected)
      }
      for (const part of remaining) permutations(remaining.filter(item => item !== part), [...order, part])
    }
    permutations(parts)
    for (const [clear, keep] of [["shadow-none", [1, 3]], ["inset-shadow-none", [0, 2]]] as const) {
      expect(resolveClassProps(cn(token(parts.join(" ")), token(prefix + clear))))
        .toEqual(compiler.style("rect", keep.map(i => parts[i]).join(" ")))
    }
  }
})

test("class and explicit writers straddling a spread stay ordered, unused getters stay lazy", () => {
  const [active, setActive] = createSignal(false)
  let reads = 0
  const inputs = () => {
    reads++
    return {
      get width(): number { throw new Error("shadowed width getter") },
      style: { border: { color: "accent" } },
      class: active() ? cn("bg-s1 rounded-md") : cn("bg-danger"),
      get testId(): string { throw new Error("shadowed getter") },
      get children(): never { throw new Error("unused content") },
    }
  }
  const tree = new FineTree()
  try {
    tree.mount(() => [
      <Col class="border-2 w-2" {...inputs()} className="w-4" testId="after" />,
      <Col class={cn("border-2 w-2")} {...inputs()} width={16} testId="after" />,
    ])
    for (const [index, on] of [false, true, false].entries()) {
      setActive(on)
      for (const host of tree.root.children) {
        const result = props(host)
        expect(result.style.border).toEqual({ width: 2, color: "accent" })
        expect(result.width).toBe(16)
        expect(result.style.fill).toBe(on ? "s1" : "danger")
        expect(result.style.radius).toBe(on ? 6 : undefined)
        expect(result.testId).toBe("after")
      }
      expect(reads).toBe(2 * (index + 1))
    }
  } finally { tree.dispose() }
})

test("theme timing defaults apply only to fields that are still missing at the host", async () => {
  const themed = await prepareTailwindCompiler({ themeCss: `@theme {
    --default-transition-duration: 420ms;
    --default-transition-timing-function: linear;
  }` })
  const token = (text: string) => ({ __sunglintTw: true as const, ...themed.componentStyle(text) })
  const transition = token("transition-colors")
  expect(resolveClassProps(transition).transition).toEqual({ colors: { durationMs: 420, easing: "linear" } })
  for (const patch of ["duration-100", "ease-out", "delay-75 ease-in"]) {
    const expected = themed.style("rect", "transition-colors " + patch)
    expect(resolveClassProps(cn(transition, token(patch)))).toEqual(expected)
    expect(resolveClassProps(cn(token(patch), transition))).toEqual(expected)
  }
})

test("JSX precedence is independent of the class spelling and of the presence of a spread", () => {
  const [active, setActive] = createSignal(false)
  const tree = new FineTree()
  try {
    tree.mount(() => [
      <Text class="text-lg font-bold" font="500 10px serif">after</Text>,
      <Text class={cn("text-lg", "font-bold")} font="500 10px serif">after</Text>,
      <Text class={active() ? "text-lg" : "text-sm"} font="500 10px serif">after</Text>,
      <Text font="500 10px serif" {...{}} className="text-lg font-bold">before</Text>,
      <Text font="500 10px serif" class={cn("text-lg", "font-bold")}>before</Text>,
    ])
    for (const value of [false, true, false]) {
      setActive(value)
      const fonts = tree.root.children.map(child => props(child).font)
      expect(fonts.slice(0, 3)).toEqual(Array(3).fill("500 10px serif"))
      expect(fonts[3]).toBe(fonts[4])
      expect(fonts[3]).toContain("700 18px")
    }
  } finally { tree.dispose() }
})

test("forwarded component aliases keep the caller's prop name and the order of opaque spread getters", () => {
  const [override, setOverride] = createSignal(true)
  const base = cn("w-2")
  let fallbacks = 0
  function Receiver(p: { className?: ClassValue }) {
    return <Col class={p.className} />
  }
  const tree = new FineTree()
  try {
    tree.mount(() => [
      <Receiver className={base} />,
      <Col class="w-2" {...{ get width() { fallbacks++; return 42 } }} classList={{ "w-5": override() }} />,
    ])
    for (const [on, calls] of [[true, 0], [false, 1], [true, 1]] as const) {
      setOverride(on)
      expect(tree.root.children.map(node => props(node).width)).toEqual([8, on ? 20 : 42])
      expect(fallbacks).toBe(calls)
    }
  } finally { tree.dispose() }
})

test("backdrop effects compile on any box host (Rect, Row, Col) and reject <Image>", () => {
  const header = 'import { Col, Image, Rect, Row } from "@sunglint/ui"; import { cn } from "@sunglint/tailwind";\n'
  for (const ok of [
    '<Rect class={cn("backdrop-glass")} />',
    '<Row class={cn("p-2", "backdrop-blur-md")} />',
    '<Col class="backdrop-glass backdrop-blur-[2px] border border-glass-border rounded-2xl" />',
    '<Rect class={flag ? cn("backdrop-glass") : "bg-s1"} />',
  ]) {
    const transformed = transformTailwindTsx(header + `export const v = ${ok}`, compiler)
    expect(transformed).toContain("backdropEffect")
  }
  expect(() => transformTailwindTsx(header + 'export const bad = <Image src="a.png" class="backdrop-glass" />', compiler))
    .toThrow(/<Image>/)
})

test("custom component single className literal or expression keeps className prop spelling", () => {
  const [active, setActive] = createSignal(false)
  function OnlyClassName(p: { className?: ClassValue }) {
    return <Col class={p.className} />
  }
  const tree = new FineTree()
  try {
    tree.mount(() => [
      <OnlyClassName className="w-4 bg-s1" />,
      <OnlyClassName className={active() ? "w-8 bg-accent" : "w-2 bg-s2"} />,
    ])
    expect(props(tree.root.children[0]).width).toBe(16)
    expect(props(tree.root.children[0]).style.fill).toBe("s1")
    for (const on of [false, true, false]) {
      setActive(on)
      expect(props(tree.root.children[1]).width).toBe(on ? 32 : 8)
      expect(props(tree.root.children[1]).style.fill).toBe(on ? "accent" : "s2")
    }
  } finally { tree.dispose() }
})

test("Text children attribute straddling a spread with class keeps JSX precedence", () => {
  const tree = new FineTree()
  try {
    tree.mount(() => [
      <Text class="text-sm" children="before" {...{ children: "after" }} />,
      <Text class="text-sm" {...{ children: "before" }} children="after" />,
    ])
    expect(props(tree.root.children[0]).text).toBe("after")
    expect(props(tree.root.children[1]).text).toBe("after")
  } finally { tree.dispose() }
})
