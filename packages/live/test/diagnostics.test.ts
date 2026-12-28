import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { FineTree, createComponent } from "@sunglint/ui/host"
import type { Child } from "@sunglint/ui"
import { buildComponentTable } from "../scripts/build-component-table"
import { compileLiveSnippet, createLiveRegistry, formatLiveDiagnostics, type LiveDiagnostic } from "../src/index"

const registry = await createLiveRegistry()

function problems(source: string): readonly LiveDiagnostic[] {
  const result = compileLiveSnippet(source, { registry })
  if (!result.ok) return result.diagnostics
  result.guard.dispose()
  return result.warnings
}

describe("what models get wrong is named, located and corrected", () => {
  test.each([
    ["HTML tags", "div", `export default () => <div>Hello</div>`, "Sunglint has no <div> element.", "Use Col or Row."],
    ["React hooks", "import", `import { useState } from "react"\nexport default () => null`, `Import from "react" is not allowed.`, "createSignal"],
    ["a missing import", "Text", `export default () => <Text text="hi" />`, "Text is not defined.", `Add \`import { Text } from "@sunglint/ui"\`.`],
    ["a component that does not exist", "Card", `import { Card } from "@sunglint/components"\nexport default () => <Card />`, `"@sunglint/components" has no export named Card.`, "Use Col"],
    ["the wrong module", "Button", `import { Button } from "@sunglint/ui"\nexport default () => <Button>Go</Button>`, `"@sunglint/ui" has no export named Button.`, `Import Button from "@sunglint/components".`],
    ["a misspelt import", "Buton", `import { Buton } from "@sunglint/components"\nexport default () => <Buton />`, `"@sunglint/components" has no export named Buton.`, "Did you mean Button?"],
    ["something only the app may use", "createRouter", `import { createRouter } from "@sunglint/ui"\nexport default () => null`, `"@sunglint/ui" has no export named createRouter.`, "belongs to the app"],
    ["an internal module", "import", `import { createHost } from "@sunglint/ui/compiler-runtime"\nexport default () => null`, `Import from "@sunglint/ui/compiler-runtime" is not allowed.`, "Available modules"],
    ["an undeclared name", "totl", `import { Text } from "@sunglint/ui"\nexport default () => { const total = 1; return <Text text={"" + totl} /> }`, "totl is not defined.", undefined],
    ["a misspelt prop", "paddding", `import { Col } from "@sunglint/ui"\nexport default () => <Col paddding={3} />`, "<Col> has no prop named paddding, so it is ignored.", "Did you mean padding?"],
    ["an unknown variant", "variant=", `import { Button } from "@sunglint/components"\nexport default () => <Button variant="primary">Go</Button>`, `variant on <Button> cannot be "primary".`, `Accepted: "default"`],
    ["a CSS length", "gap=", `import { Col } from "@sunglint/ui"\nexport default () => <Col gap="8px" />`, "gap on <Col> does not take a string.", "Write gap={…}."],
    ["CSS style keys", "backgroundColor", `import { Col } from "@sunglint/ui"\nexport default () => <Col style={{ backgroundColor: "red" }} />`, "The style of <Col> has no key backgroundColor, so it is ignored.", "Use a Tailwind class"],
    ["CSS transform keys", "x:", `import { Col } from "@sunglint/ui"\nexport default () => <Col transform={{ x: 4, scale: 2 }} />`, "The transform of <Col> has no key x, so it is ignored.", "translateX"],
    ["transform keys behind a function", "x:", `import { Col } from "@sunglint/ui"\nexport default () => <Col transform={() => ({ x: 4 })} />`, "The transform of <Col> has no key x, so it is ignored.", "translateX"],
    ["a CSS transform", "transform=", `import { Col } from "@sunglint/ui"\nexport default () => <Col transform="scale" />`, "transform on <Col> does not take a string.", "Write transform={…}."],
    ["text in a container", "Hello", `import { Col } from "@sunglint/ui"\nexport default () => <Col>Hello</Col>`, "<Col> does not draw text children, so this text is lost.", "Wrap it: <Text"],
    ["an assignment to shared state", "ui.Text =", `import * as ui from "@sunglint/ui"\nui.Text = 1\nexport default () => null`, "ui is shared with the host and cannot be changed.", "Copy it"],
  ])("%s", (_name, at, source, message, hint) => {
    const found = problems(source)
    expect(found.map(d => d.message)).toEqual([message])
    if (hint) expect(found[0].hint).toContain(hint)
    expect(source.split("\n")[found[0].line! - 1].slice(found[0].column)).toStartWith(at)
  })

  test("every problem in a snippet is reported together, with its line, reason and fix", () => {
    const source = `import { Col } from "@sunglint/ui"
export default () => (
  <Col>
    <div />
    <span />
  </Col>
)`
    expect(formatLiveDiagnostics(source, problems(source))).toBe(`Line 4, error: Sunglint has no <div> element.
  <div />
   ^
  Fix: Use Col or Row.

Line 5, error: Sunglint has no <span> element.
  <span />
   ^
  Fix: Use Text.`)
  })

  test("types, locals, shadowed imports and spreads raise nothing", () => {
    expect(problems(`
import { Col, Text, createSignal, type Child } from "@sunglint/ui"
interface Row { name: string; window?: Window }
type Pick2<T> = { [K in keyof T]: T[K] }
export default function View({ rows = [] as Row[], ...rest }: { rows?: Pick2<Row>[] }): Child {
  const [n] = createSignal<number>(0)
  const Local = (props: { odd: string }) => <Text text={props.odd} />
  const extra = { gap: 4 }
  label: for (const { name: alias } of rows) { if (alias) continue label }
  return <Col {...extra} {...rest}><Local odd="fine" />{rows.map(({ name }) => <Text text={name + n()} />)}</Col>
}`)).toEqual([])
  })
})

test("the prop table matches the components' types", async () => {
  expect(readFileSync(new URL("../src/component-table.ts", import.meta.url), "utf8")).toBe(await buildComponentTable())
}, 30_000)

/** The documentation's demos are the largest body of correct Sunglint code, so they catch both false alarms and changed behaviour. */
test("documentation demos raise no diagnostics and render the same confined", async () => {
  const docs = join(import.meta.dir, "../../../docs")
  const files = (readdirSync(docs, { recursive: true }) as string[]).filter(file => /_demos[\\/][^\\/]+\.tsx$/.test(file)).sort()
  const open = await createLiveRegistry({ profile: "docs" })
  const plain = await createLiveRegistry({ sandbox: "none" })
  const { random } = Math, { now } = Date
  function outline(source: string, using: typeof registry): string | undefined {
    const result = compileLiveSnippet(source, { registry: using })
    if (!result.ok) return undefined
    const tree = new FineTree()
    const lines: string[] = []
    const walk = (node: { spec: { kind: string; props: object }; layoutChildren: readonly never[] }, depth: number) => {
      const { text, runs } = node.spec.props as { text?: string; runs?: readonly { text: string }[] }
      lines.push(`${" ".repeat(depth)}${node.spec.kind} ${text ?? runs?.map(run => run.text).join("") ?? ""}`)
      for (const child of node.layoutChildren) walk(child, depth + 1)
    }
    try {
      tree.mount(() => createComponent(result.component as (props: object) => Child, {}))
      walk(tree.root as never, 0)
    } catch (error) {
      lines.push(`threw ${String(error)}`)
    } finally {
      tree.dispose()
      result.guard.dispose()
    }
    return lines.join("\n")
  }

  let compared = 0
  Math.random = () => 0.5
  Date.now = () => 1.7e12
  try {
    for (const file of files) {
      const source = readFileSync(join(docs, file), "utf8")
      const checked = compileLiveSnippet(source, { registry: open })
      expect({ file, problems: checked.ok ? checked.warnings : checked.diagnostics }).toEqual({ file, problems: [] })
      const confined = outline(source, registry)
      if (confined === undefined) continue
      expect({ file, outline: confined }).toEqual({ file, outline: outline(source, plain)! })
      compared++
    }
  } finally {
    Math.random = random
    Date.now = now
  }
  // The rest use GPU programs or browser globals, which generated code may not.
  expect(files.length - compared).toBeLessThanOrEqual(3)
}, 30_000)
