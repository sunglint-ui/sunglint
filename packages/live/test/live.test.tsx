import { describe, expect, test } from "bun:test"
import { Col, createSignal, type Child } from "@sunglint/ui"
import { FineTree, createComponent } from "@sunglint/ui/host"
import {
  APP_ONLY_UI_EXPORTS,
  LiveView,
  compileLiveSnippet,
  createLiveMarkdownCodeRenderer,
  createLiveRegistry,
  parseLiveFenceMeta,
  prepareTailwindCompiler,
} from "../src/index"

function collectTexts(node: { spec: { kind: string; props: unknown }; layoutChildren: readonly any[]; children?: readonly any[] }): string[] {
  const out: string[] = []
  if (node.spec.kind === "text") {
    const text = (node.spec.props as { text?: string }).text
    if (text !== undefined) out.push(text)
  } else if (node.spec.kind === "paragraph") {
    const runs = (node.spec.props as { runs?: readonly { text: string }[] }).runs
    if (runs) out.push(runs.map(r => r.text).join(""))
  }
  const kids = node.layoutChildren.length ? node.layoutChildren : (node.children ?? [])
  for (const child of kids) out.push(...collectTexts(child))
  return out
}

describe("@sunglint/live capability profiles and compilation", () => {
  test("generative profile strips app/desktop-shell APIs while enabling Tailwind and host modules", async () => {
    const registry = await createLiveRegistry({
      profile: "generative",
      hostModules: {
        "@sunglint/host": {
          greeting: "Welcome from host",
        },
      },
    })

    const uiMod = registry.resolve("@sunglint/ui")!
    for (const appOnly of APP_ONLY_UI_EXPORTS) {
      expect(uiMod[appOnly]).toBeUndefined()
    }
    expect(typeof uiMod.Col).toBe("function")
    expect(typeof uiMod.createSignal).toBe("function")
    expect(typeof uiMod.ErrorBoundary).toBe("function")
    expect(registry.resolve("@sunglint/native/app")).toBeUndefined()

    // Trying to import desktop native APIs fails at compile time.
    const nativeAttempt = compileLiveSnippet(
      `import { Window } from "@sunglint/native/app"\nexport default () => Window`,
      { registry },
    )
    expect(nativeAttempt.ok).toBe(false)
    if (!nativeAttempt.ok) expect(nativeAttempt.diagnostics[0].stage).toBe("sandbox")

    // Tailwind + host-injected module works synchronously in generative profile!
    const ok = compileLiveSnippet(
      `
import { Col, Text } from "@sunglint/ui"
import { greeting } from "@sunglint/host"

export function Card() {
  return <Col class="p-3 rounded-md bg-panel"><Text text={greeting} /></Col>
}
`,
      { registry },
    )
    expect(ok.ok).toBe(true)
    if (!ok.ok) throw new Error(ok.diagnostics.map(d => d.message).join("\n"))

    const tree = new FineTree()
    try {
      tree.mount(() => createComponent(ok.component as (p: Record<string, unknown>) => Child, {}))
      expect(collectTexts(tree.root)).toEqual(["Welcome from host"])
      const col = tree.root.layoutChildren[0]
      expect((col.spec.props as { padding?: number; style?: { fill?: string; radius?: number } })).toMatchObject({
        padding: 12,
        style: { fill: "panel", radius: 6 },
      })
    } finally {
      tree.dispose()
    }
  })

  test("parseLiveFenceMeta detects live fences and parses options", () => {
    expect(parseLiveFenceMeta("tsx", 'live height=240 mode=split title="Button Demo"')).toEqual({
      live: true,
      lang: "tsx",
      height: 240,
      mode: "split",
      title: "Button Demo",
      profile: undefined,
      minHeight: undefined,
      maxHeight: undefined,
      padding: undefined,
    })
    expect(parseLiveFenceMeta("sunglint", "profile=generative")).toMatchObject({
      live: true,
      lang: "sunglint",
      profile: "generative",
    })
    expect(parseLiveFenceMeta("ts", "")).toMatchObject({ live: false, lang: "ts" })
    expect(parseLiveFenceMeta("json", "live")).toMatchObject({ live: false, lang: "json" })
  })

  test("uses the app theme and Tailwind precedence in a Live registry", async () => {
    const tailwindCompiler = await prepareTailwindCompiler({
      themeCss: "@theme { --spacing: 0.5rem; --radius-card: 0.625rem; --theme-accent: cyan; }",
      rootFontSize: 20,
    })
    const registry = await createLiveRegistry({ tailwindCompiler })
    const source = [
      'import { Col } from "@sunglint/ui"',
      'import { createTheme } from "@sunglint/tailwind"',
      'export const mode = createTheme({}, "light").mode',
      'export default () => <Col style={{ radius: 2 }} class="p-4 p-2 w-3 rounded-card shadow-inner" width={75} />',
    ].join("\n")
    const result = compileLiveSnippet(source, { registry })
    if (!result.ok) throw new Error(result.diagnostics.map(d => d.message).join("\n"))
    expect(result.exports.mode).toBe("light")
    const tree = new FineTree()
    try {
      tree.mount(() => createComponent(result.component as (p: Record<string, unknown>) => Child, {}))
      expect(tree.root.layoutChildren[0].spec.props).toMatchObject({
        padding: 40, width: 75, style: { radius: 12.5, shadow: [{ inset: true }] },
      })
    } finally {
      tree.dispose()
    }

    const unknown = compileLiveSnippet(source.replace("rounded-card", "rounded-missing"), { registry })
    expect(unknown).toMatchObject({
      ok: false,
      diagnostics: [{ stage: "pretransform", line: 4, message: expect.stringContaining("unknown utility class") }],
    })
  })

  test("compiles and mounts live Button and Tailwind snippets under generative profile", async () => {
    const snippets = [
      {
        name: "button.tsx",
        source: `
import { Row } from "@sunglint/ui"
import { Button } from "@sunglint/components"
export default () => (
  <Row gap={8}>
    <Button>Primary</Button>
    <Button variant="outline" size="sm">Outline</Button>
    <Button variant="destructive">Delete</Button>
  </Row>
)
`,
      },
      {
        name: "tailwind.tsx",
        source: `
import { Col, Text } from "@sunglint/ui"
export default () => (
  <Col class="p-4 gap-2 rounded-xl bg-surface border border-border shadow-md">
    <Text text="Tailwind live" class="text-sm font-semibold text-text" />
  </Col>
)
`,
      },
    ]
    const registry = await createLiveRegistry({ profile: "generative" })

    for (const { name, source } of snippets) {
      const result = compileLiveSnippet(source, { filename: name, registry })
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error(`${name}: ${result.diagnostics.map(d => d.message).join("\n")}`)

      const tree = new FineTree()
      try {
        tree.mount(() => createComponent(result.component as (p: Record<string, unknown>) => Child, {}))
        expect(tree.root.layoutChildren.length).toBeGreaterThan(0)
      } finally {
        tree.dispose()
      }
    }
  })
})

describe("@sunglint/live Markdown code renderer & streaming Generative UI", () => {
  test("createLiveMarkdownCodeRenderer skips ordinary blocks, renders live blocks, and isolates runtime crashes", () => {
    const errors: unknown[] = []
    const renderCode = createLiveMarkdownCodeRenderer({
      profile: "generative",
      onError: err => errors.push(err),
    })

    expect(renderCode({ lang: "ts", meta: "", code: "const ordinaryCode = 42" })).toBeUndefined()

    const tree = new FineTree()
    try {
      tree.mount(() => (
        <Col>
          {renderCode({
            lang: "tsx",
            meta: 'live title="Counter"',
            code: 'import { Col, Text } from "@sunglint/ui"\nexport default () => <Col class="p-2 bg-panel"><Text text="Live OK" /></Col>',
          })}
          {renderCode({
            lang: "sunglint",
            meta: "",
            code: 'import { Text } from "@sunglint/ui"\nexport default function Broken() { throw new Error("widget exploded") }',
          })}
        </Col>
      ))
      const texts = collectTexts(tree.root)
      expect(texts).toContain("Live OK")
      expect(texts).toContain("Live runtime error")
      expect(texts).toContain("widget exploded")
      expect(errors.length).toBe(1)
    } finally {
      tree.dispose()
    }
  })

  test("LiveView keeps its last good UI through incomplete source and a theme change", async () => {
    const [registry, setRegistry] = createSignal(await createLiveRegistry())
    const [code, setCode] = createSignal(`
import { Text } from "@sunglint/ui"
export default () => <Text text="Version 1" />
`)
    const [streaming, setStreaming] = createSignal(true)

    const tree = new FineTree()
    try {
      tree.mount(() => <LiveView code={code()} streaming={streaming()} registry={registry()} />)
      expect(collectTexts(tree.root)).toEqual(["Version 1"])

      // Mid-stream incomplete syntax must NOT flash a compile error or unmount Version 1.
      setCode(`
import { Text } from "@sunglint/ui"
export default () => <Text text="Version 2
`)
      expect(collectTexts(tree.root)).toEqual(["Version 1"])

      const tailwindCompiler = await prepareTailwindCompiler({ themeCss: "@theme { --theme-accent: violet; }" })
      setRegistry(await createLiveRegistry({ tailwindCompiler }))
      expect(collectTexts(tree.root)).toEqual(["Version 1"])

      // Stream finishes with valid code -> swaps smoothly to Version 2!
      setCode(`
import { Text } from "@sunglint/ui"
export default () => <Text text="Version 2 violet" class="text-accent" />
`)
      setStreaming(false)
      expect(collectTexts(tree.root)).toEqual(["Version 2 violet"])
    } finally {
      tree.dispose()
    }
  })

  test("createLiveRegistry({ tailwind: false }) skips Tailwind compiler and conditional classList compiles in Live", async () => {
    const noTw = await createLiveRegistry({ tailwind: false })
    expect(noTw.tailwindCompiler).toBeUndefined()
    const plain = compileLiveSnippet(`import { Text } from "@sunglint/ui"\nexport default () => <Text text="No TW" />`, { registry: noTw })
    expect(plain.ok).toBe(true)

    const withTw = await createLiveRegistry()
    const compiled = compileLiveSnippet(`
import { Row, Rect, Text, createSignal } from "@sunglint/ui"
export default function Demo() {
  const [on] = createSignal(true)
  return (
    <Row class="justify-between gap-2">
      <Text class="italic line-through text-sm" text="Old" />
      <Rect class="rounded-md hover:shadow-md" classList={{ "bg-accent": on(), "bg-surface": !on() }} />
    </Row>
  )
}
`, { registry: withTw })
    expect(compiled.ok).toBe(true)
  })
})
