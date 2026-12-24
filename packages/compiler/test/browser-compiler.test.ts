import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import * as sunglint from "@sunglint/ui"
import * as compilerRuntime from "@sunglint/ui/compiler-runtime"
import { FineTree, createComponent } from "@sunglint/ui/host"
import { compileLiveTsx, type LiveModuleResolver } from "../src/browser"

let lastSegmentedChange: ((v: string) => void) | undefined

const baseModules: Record<string, Record<string, unknown>> = {
  "@sunglint/ui": sunglint as unknown as Record<string, unknown>,
  "@sunglint/ui/compiler-runtime": compilerRuntime as unknown as Record<string, unknown>,
  "@sunglint/components": {
    SegmentedControl: (props: { value?: string; onChange?: (v: string) => void }) => {
      lastSegmentedChange = props.onChange
      return sunglint.Text({ get text() { return `axis:${props.value}` } })
    },
  },
}

const resolveBase: LiveModuleResolver = id => baseModules[id]

function collectTexts(node: { spec: { kind: string; props: unknown }; layoutChildren: readonly any[] }): string[] {
  const out: string[] = []
  if (node.spec.kind === "text") {
    const text = (node.spec.props as { text?: string }).text
    if (text !== undefined) out.push(text)
  }
  for (const child of node.layoutChildren) out.push(...collectTexts(child))
  return out
}

describe("@sunglint/compiler/browser", () => {
  test("compiles TSX + TypeScript erasure + reactive FineTree execution without Vite or Bun", () => {
    const source = `
import { Col, Text, createSignal, type Accessor } from "@sunglint/ui"
import type { Child } from "@sunglint/ui"

interface CounterProps {
  initial?: number
  label: string
}

type Mode = "inc" | "dec"

const identity = <T,>(value: T): T => value

export function Counter({ initial = 0, label }: CounterProps): Child {
  const [count, setCount] = createSignal<number>(initial)
  const read: Accessor<number> = () => identity<number>(count())
  const suffix = "!" as const
  const mode = "inc" satisfies Mode

  return (
    <Col gap={8}>
      <Text text={\`\${label}: \${read()}\${suffix} (\${mode})\`} />
    </Col>
  )
}

export const helper = (a?: number, b: number = 2): number => (a ?? 0)! + b
`

    const compiled = compileLiveTsx(source, {
      allowedImports: ["@sunglint/ui"],
      sandbox: "strict",
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join("\n"))

    expect(compiled.imports).toContain("@sunglint/ui")
    expect(compiled.imports).toContain("@sunglint/ui/compiler-runtime")
    expect(compiled.exportNames).toEqual(["Counter", "helper"])

    const evaluated = compiled.evaluate(resolveBase)
    expect(evaluated.ok).toBe(true)
    if (!evaluated.ok) throw new Error(evaluated.diagnostic.message)

    expect(evaluated.componentName).toBe("Counter")
    expect(typeof evaluated.component).toBe("function")
    expect((evaluated.exports.helper as (a?: number, b?: number) => number)(3)).toBe(5)
    expect((evaluated.exports.helper as (a?: number, b?: number) => number)(undefined, 4)).toBe(4)

    const tree = new FineTree()
    try {
      tree.mount(() => createComponent(evaluated.component as any, { initial: 7, label: "Count" }))
      expect(collectTexts(tree.root)).toEqual(["Count: 7! (inc)"])
    } finally {
      tree.dispose()
    }
  })

  test("wraps bare JSX snippets and unexported PascalCase components ergonomically", () => {
    const bareJsx = `
import { Col, Text, createSignal } from "@sunglint/ui"
const [msg] = createSignal("Hello from bare JSX");
<Col><Text text={msg()} /></Col>
`
    const res1 = compileLiveTsx(bareJsx, { allowedImports: ["@sunglint/ui"], sandbox: "strict" })
    expect(res1.ok).toBe(true)
    if (!res1.ok) throw new Error(res1.diagnostics.map(d => d.message).join("\n"))
    const eval1 = res1.evaluate(resolveBase)
    expect(eval1.ok).toBe(true)
    if (!eval1.ok) throw new Error(eval1.diagnostic.message)

    const tree1 = new FineTree()
    try {
      tree1.mount(() => createComponent(eval1.component as any, {}))
      expect(collectTexts(tree1.root)).toEqual(["Hello from bare JSX"])
    } finally {
      tree1.dispose()
    }

    const unexportedFn = `
import { Text } from "@sunglint/ui"
function Greeting() {
  return <Text text="Auto exported" />
}
`
    const res2 = compileLiveTsx(unexportedFn, { allowedImports: ["@sunglint/ui"], sandbox: "strict" })
    expect(res2.ok).toBe(true)
    if (!res2.ok) throw new Error(res2.diagnostics.map(d => d.message).join("\n"))
    const eval2 = res2.evaluate(resolveBase)
    expect(eval2.ok).toBe(true)
    if (!eval2.ok) throw new Error(eval2.diagnostic.message)
    const tree2 = new FineTree()
    try {
      tree2.mount(() => createComponent(eval2.component as any, {}))
      expect(collectTexts(tree2.root)).toEqual(["Auto exported"])
    } finally {
      tree2.dispose()
    }
  })

  test("enforces import allowlist and strict sandbox restrictions", () => {
    const blockedImport = compileLiveTsx(
      `import { secret } from "https://evil.example/mod.js"\nexport default () => secret`,
      { allowedImports: ["@sunglint/ui"], sandbox: "strict" },
    )
    expect(blockedImport.ok).toBe(false)
    if (!blockedImport.ok) {
      expect(blockedImport.diagnostics[0].stage).toBe("sandbox")
      expect(blockedImport.diagnostics[0].message).toContain("https://evil.example/mod.js")
    }

    const unsafeGlobals = [
      `export const a = () => window.location.href`,
      `export const b = () => fetch("https://evil.example")`,
      `export const c = () => eval("1 + 1")`,
      `export const d = () => new Function("return 1")()`,
      `export const e = () => ({}).constructor`,
      `export const f = () => ({})["__proto__"]`,
      `export const g = () => import("fs")`,
      `export const h = () => import.meta.url`,
    ]
    for (const code of unsafeGlobals) {
      const res = compileLiveTsx(code, { sandbox: "strict" })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.diagnostics[0].stage).toBe("sandbox")
    }

    // Non-reference identifiers (object keys, property names, local shadowed variables) must NOT false-positive.
    const safeUses = `
import { Col, Text } from "@sunglint/ui"
export function SafeCard() {
  const item = { location: "Tokyo", parent: "Asia", window: "Morning" }
  const fetch = (x: string) => x.toUpperCase()
  return <Col><Text text={fetch(item.location)} /></Col>
}
`
    const safeRes = compileLiveTsx(safeUses, { allowedImports: ["@sunglint/ui"], sandbox: "strict" })
    expect(safeRes.ok).toBe(true)
  })

  test("handles TypeScript classes, optional params, this param, re-exports, and returns structured parse diagnostics", () => {
    const classCode = `
interface Named { name: string }
class Model implements Named {
  public readonly name: string
  private count!: number
  constructor(name: string) {
    this.name = name
    this.count = 1
  }
  public getLabel(this: Model, prefix?: string): string {
    return (prefix ?? "") + this.name + ":" + this.count
  }
}
export default function run() {
  return new Model("ok").getLabel("v-")
}
`
    const res = compileLiveTsx(classCode, { sandbox: "strict" })
    expect(res.ok).toBe(true)
    if (!res.ok) throw new Error(res.diagnostics.map(d => d.message).join("\n"))
    const ev = res.evaluate(resolveBase)
    expect(ev.ok).toBe(true)
    if (!ev.ok) throw new Error(ev.diagnostic.message)
    expect((ev.exports.default as () => string)()).toBe("v-ok:1")

    const broken = compileLiveTsx(`export function Broken( { return <Text`, { sandbox: "strict" })
    expect(broken.ok).toBe(false)
    if (!broken.ok) {
      expect(broken.diagnostics[0].stage).toBe("parse")
      expect(broken.diagnostics[0].line).toBeGreaterThan(0)
    }
  })

  test("compiles stacks TSX snippet via browser compiler and mounts reactively on FineTree", () => {
    const source = `
import { Col, Row, Show, Text, createSignal } from "@sunglint/ui"
import { SegmentedControl } from "@sunglint/components"

export default function StacksPreview() {
  const [axis, setAxis] = createSignal("horizontal")
  return (
    <Col gap={8}>
      <SegmentedControl value={axis()} onChange={setAxis} />
      <Show when={axis() === "horizontal"} fallback={<Col gap={4}><Text text="Source" /><Text text="Output" /></Col>}>
        <Row gap={4}><Text text="Source" /><Text text="Output" /></Row>
      </Show>
    </Col>
  )
}
`
    const compiled = compileLiveTsx(source, {
      filename: "stacks.tsx",
      allowedImports: ["@sunglint/ui", "@sunglint/components"],
      sandbox: "strict",
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join("\n"))
    const evaluated = compiled.evaluate(resolveBase)
    expect(evaluated.ok).toBe(true)
    if (!evaluated.ok) throw new Error(evaluated.diagnostic.message)
    expect(typeof evaluated.component).toBe("function")

    const tree = new FineTree()
    try {
      tree.mount(() => createComponent(evaluated.component as any, {}))
      expect(collectTexts(tree.root)).toEqual(["axis:horizontal", "Source", "Output"])
      expect(tree.root.layoutChildren[0].layoutChildren[1].spec.kind).toBe("row")
      lastSegmentedChange!("vertical")
      expect(collectTexts(tree.root)).toEqual(["axis:vertical", "Source", "Output"])
      expect(tree.root.layoutChildren[0].layoutChildren[1].spec.kind).toBe("col")
    } finally {
      tree.dispose()
    }
  })
})
