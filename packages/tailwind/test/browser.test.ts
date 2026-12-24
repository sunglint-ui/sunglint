import { expect, test } from "bun:test"
import * as sunglint from "@sunglint/ui"
import * as compilerRuntime from "@sunglint/ui/compiler-runtime"
import { FineTree, createComponent } from "@sunglint/ui/host"
import { compileLiveTsx } from "../../compiler/src/browser"
import * as tailwindRuntime from "../src/runtime"
import { transformTailwindTsx } from "../src/browser"

test("transformTailwindTsx + compileLiveTsx compiles a Tailwind TSX snippet and mounts reactively", () => {
  const source = `
import { Col, Rect, Text, createSignal } from "@sunglint/ui"
import { Switch } from "@sunglint/components"

export function TailwindPreview() {
  const [accent, setAccent] = createSignal(false)
  return (
    <Col class="gap-3">
      <Switch label="Fill color" checked={accent()} onChange={setAccent} />
      <Col class="gap-2">
        <Rect
          class="h-8 w-20 rounded-md"
          classList={{ "bg-selection": accent(), "bg-control": !accent() }}
        />
        <Text text="Swatch" class="text-xs text-muted-text" />
      </Col>
    </Col>
  )
}
`

  const compiled = compileLiveTsx(source, {
    filename: "tailwind.tsx",
    preTransform: code => transformTailwindTsx(code),
    allowedImports: ["@sunglint/ui", "@sunglint/components"],
    sandbox: "strict",
  })
  expect(compiled.ok).toBe(true)
  if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join("\n"))

  let toggleFill: ((next: boolean) => void) | undefined
  const modules: Record<string, Record<string, unknown>> = {
    "@sunglint/ui": sunglint as unknown as Record<string, unknown>,
    "@sunglint/ui/compiler-runtime": compilerRuntime as unknown as Record<string, unknown>,
    "@sunglint/tailwind/runtime": tailwindRuntime as unknown as Record<string, unknown>,
    "@sunglint/components": {
      Button: (props: { label?: string; onPress?: () => void }) =>
        sunglint.Text({ text: props.label ?? "", onClick: props.onPress }),
      Switch: (props: { label?: string; checked?: boolean; onChange?: (v: boolean) => void }) => {
        if (props.label === "Fill color") toggleFill = props.onChange
        return sunglint.Text({ get text() { return `${props.label}:${props.checked}` } })
      },
    },
  }

  const evaluated = compiled.evaluate(id => modules[id])
  expect(evaluated.ok).toBe(true)
  if (!evaluated.ok) throw new Error(evaluated.diagnostic.message)
  expect(evaluated.componentName).toBe("TailwindPreview")

  const tree = new FineTree()
  try {
    tree.mount(() => createComponent(evaluated.component as any, {}))
    const rootCol = tree.root.layoutChildren[0]
    expect(rootCol.spec.kind).toBe("col")
    // Second section's dynamic swatch Rect: starts with bg-control, switches to bg-selection on toggle!
    const secondSection = rootCol.layoutChildren[1]
    const dynamicSwatch = secondSection.layoutChildren[0]
    expect((dynamicSwatch.spec.props as { style?: { fill?: string } }).style?.fill).toBe("control")
    toggleFill!(true)
    expect((dynamicSwatch.spec.props as { style?: { fill?: string } }).style?.fill).toBe("selection")
  } finally {
    tree.dispose()
  }
})

test("Text writers keep JSX ordering and getter counts across formatting, comments and class lowering", () => {
  const modules: Record<string, Record<string, unknown>> = {
    "@sunglint/ui": sunglint,
    "@sunglint/ui/compiler-runtime": compilerRuntime,
    "@sunglint/tailwind/runtime": tailwindRuntime,
  }
  for (const [end, body] of [
    ["/>", undefined], ["></Text>", undefined], [">\n  </Text>", undefined],
    [">{/* note */}</Text>", undefined], [">\r\n  {/* note */}\n</Text>", undefined],
    ["> </Text>", " "], [">value</Text>", "value"], ['>{"expr"}</Text>', "expr"],
  ] as const) for (const spreadLast of [true, false]) for (const style of ["", 'class="text-sm"']) {
    const children = 'children={p.read("explicit")}'
    const writers = spreadLast ? children + " {...p.rest}" : "{...p.rest} " + children
    const source = `import { Text } from "@sunglint/ui"
      export default function App(p) { return <Text ${style} ${writers}${end} }`
    const compiled = compileLiveTsx(source, { preTransform: code => transformTailwindTsx(code) })
    if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join("\n"))
    const loaded = compiled.evaluate(id => modules[id])
    if (!loaded.ok) throw new Error(loaded.diagnostic.message)
    const tree = new FineTree()
    const [value, set] = sunglint.createSignal("1")
    const reads: string[] = []
    const read = (key: string) => { reads.push(key); return key + value() }
    try {
      tree.mount(() => createComponent(loaded.component as (p: Record<string, unknown>) => sunglint.Child, {
        read, rest: { get children() { return read("spread") } },
      }))
      for (const suffix of ["1", "2"]) {
        set(suffix)
        const chosen = spreadLast ? "spread" : "explicit"
        const { spec } = tree.root.layoutChildren[0]
        expect(spec.kind === "text" && spec.props.text, source).toBe(body ?? chosen + suffix)
        expect(reads.splice(0), source).toEqual(body === undefined ? [chosen] : [])
      }
    } finally { tree.dispose() }
  }
})
