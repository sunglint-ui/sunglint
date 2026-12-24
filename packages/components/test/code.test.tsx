/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, createSignal } from "@sunglint/ui"
import { FineTree } from "@sunglint/ui/host"
import { render } from "../../testing/src"
import {
  Code, CodeDiff, CodeEditor,
  autoIndentNewline, buildSplitDiffRows, codeRuns, collapseDiffRows, computeInlineDiff, computeLineDiff,
  indentCodeSelection, offsetToLineColumn, resolveCodeLanguage, toggleLineComment,
  type CodeCursorPosition, type CodeEditorHandle, type CodeLanguage,
} from "../src"

describe("code-tokens & language resolution", () => {
  test("resolves aliases and preserves every UTF-16 character across all languages", () => {
    expect(resolveCodeLanguage("md")).toBe("markdown")
    expect(resolveCodeLanguage("rs")).toBe("rust")
    expect(resolveCodeLanguage("py")).toBe("python")
    expect(resolveCodeLanguage("wgsl")).toBe("wgsl")
    expect(resolveCodeLanguage("svg")).toBe("html")
    expect(resolveCodeLanguage("patch")).toBe("diff")

    const samples: Record<CodeLanguage, string> = {
      text: "plain text\nline 2",
      typescript: "export const value: number = 42 // hi\n",
      tsx: "export const App = () => <Row gap={8}>{'ok'}</Row>",
      javascript: "const re = /abc/gi; return 'hello'",
      jsx: "<Col><Text text='hi' /></Col>",
      json: '{"enabled": true, "count": 3, "label": "ok"}',
      bash: "# comment\nbun test --isolate 'foo'",
      css: "@layer base { --accent: #3b82f6; }",
      markdown: "# Title\n\n> Quote **bold** *italic* `code` [link](https://sunglint.dev)\n\n```wgsl\n@fragment fn fs() -> vec4f { return vec4f(1.0); }\n```\n",
      wgsl: "@group(0) @binding(0) var<uniform> vp: vec4f;\n@fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }",
      rust: "#[derive(Debug)]\npub fn main() { println!(\"ok\"); let x: usize = 1; }",
      python: "@dataclass\ndef greet(name: str) -> str:\n    # hi\n    return f'hello {name}'",
      html: "<!-- note --><div class=\"card\">Hello</div>",
      diff: "--- a/app.ts\n+++ b/app.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n",
    }

    for (const [lang, source] of Object.entries(samples) as [CodeLanguage, string][]) {
      const runs = codeRuns(source, lang)
      expect(runs.map(r => r.text).join("")).toBe(source)
      if (lang !== "text") {
        expect(runs.some(r => r.color !== undefined)).toBe(true)
      }
    }
  })

  test("markdown tokenizer highlights headings, inline syntax, and nested fenced code blocks", () => {
    const md = "# Heading\n\n```ts\nconst x = 1\n```"
    const runs = codeRuns(md, "markdown")
    expect(runs.some(r => r.text === "#" && r.color === "codeKeyword")).toBe(true)
    expect(runs.some(r => r.text.includes("Heading") && r.color === "codeTag")).toBe(true)
    expect(runs.some(r => r.text === "const" && r.color === "codeKeyword")).toBe(true)
    expect(runs.some(r => r.text === "1" && r.color === "codeNumber")).toBe(true)
  })
})

describe("Code component", () => {
  test("renders optional header, copy button, and invokes onCopy", () => {
    const copied: string[] = []
    const view = render(
      () => (
        <Code
          code={"const x = 1\nconst y = 2"}
          language="typescript"
          filename="demo.ts"
          copyable
          lineNumbers
          highlightLines={[2]}
          onCopy={code => copied.push(code)}
        />
      ),
      { size: { width: 640, height: 240 } },
    )
    try {
      expect(view.snapshot().some(n => n.label === "demo.ts")).toBe(true)
      const copyBtn = view.getByRole("button", { name: "Copy code" })
      expect(view.click(copyBtn)).toBe(true)
      expect(copied).toEqual(["const x = 1\nconst y = 2"])
      expect(view.getByRole("button", { name: "Copied code" })).toBeDefined()
    } finally {
      view.unmount()
    }
  })
})

describe("CodeEditor helpers & component", () => {
  test("offsetToLineColumn, indentCodeSelection, autoIndentNewline, and toggleLineComment work accurately", () => {
    expect(offsetToLineColumn("abc\ndef\nghi", 0)).toEqual({ line: 1, column: 1 })
    expect(offsetToLineColumn("abc\ndef\nghi", 5)).toEqual({ line: 2, column: 2 })

    // Single-line and multi-line Tab / Shift+Tab
    const indented = indentCodeSelection("a\nb\nc", 0, 3, "  ", false)
    expect(indented.value).toBe("  a\n  b\nc")
    const dedented = indentCodeSelection(indented.value, indented.anchor, indented.focus, "  ", true)
    expect(dedented.value).toBe("a\nb\nc")

    // Auto-indent after opening brace
    const nl = autoIndentNewline("  if (ok) {", 11, 11, "  ")
    expect(nl.value).toBe("  if (ok) {\n    ")
    expect(nl.focus).toBe(16)

    // Toggle line comments
    const commented = toggleLineComment("const a = 1\nconst b = 2", 0, 20, "typescript")
    expect(commented?.value).toBe("// const a = 1\n// const b = 2")
    const uncommented = toggleLineComment(commented!.value, commented!.anchor, commented!.focus, "typescript")
    expect(uncommented?.value).toBe("const a = 1\nconst b = 2")
  })

  test("CodeEditor handles Tab indent, auto-indent, Cmd+/, and emits cursor coordinates", () => {
    const [code, setCode] = createSignal("fn main() {")
    const cursors: CodeCursorPosition[] = []
    const view = render(
      () => (
        <CodeEditor
          value={code()}
          onChange={setCode}
          onCursorChange={pos => cursors.push(pos)}
          language="rust"
          ariaLabel="Rust editor"
          height={220}
        />
      ),
      { size: { width: 640, height: 260 } },
    )
    try {
      const box = view.getByRole("textbox", { name: "Rust editor" })
      expect(view.click(box)).toBe(true)

      // Move to end and press Enter -> auto-indents by 2 spaces after '{'
      view.pressKey("End")
      view.pressKey("Enter")
      expect(code()).toBe("fn main() {\n  ")
      expect(cursors.at(-1)?.line).toBe(2)
      expect(cursors.at(-1)?.column).toBe(3)

      // Tab inserts 2 more spaces; Shift+Tab dedents 2 spaces
      view.pressKey("Tab")
      expect(code()).toBe("fn main() {\n    ")
      view.pressKey("Tab", { shiftKey: true })
      expect(code()).toBe("fn main() {\n  ")

      // Cmd+/ toggles comment on active line
      view.pressKey("ArrowUp")
      view.pressKey("/", { metaKey: true })
      expect(code()).toBe("// fn main() {\n  ")
    } finally {
      view.unmount()
    }
  })

  test("the handle selects a range and scrolls to it, and marks draw without focus", () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`)
    const text = lines.join("\n")
    const at = text.indexOf("line 150")
    const cursors: CodeCursorPosition[] = []
    let handle: CodeEditorHandle | undefined
    const view = render(
      () => (
        <CodeEditor
          ref={next => { handle = next }} value={text} height={200} ariaLabel="Editor"
          onCursorChange={pos => cursors.push(pos)}
          highlights={[{ start: 0, end: 4 }, { start: at, end: at + 8 }]} activeHighlight={1}
        />
      ),
      { size: { width: 480, height: 240 } },
    )
    try {
      handle!.select(at, at + 8)
      view.advanceTime(16)
      expect(cursors.at(-1)).toMatchObject({ line: 150, selectionLength: 8 })
      // The first visible row is a click target only after the editor has scrolled.
      const { x, y } = view.getByRole("textbox", { name: "Editor" }).bounds
      view.click({ x: x + 100, y: y + 40 })
      expect(cursors.at(-1)!.line).toBeGreaterThan(130)
    } finally {
      view.unmount()
    }
  })

  test("the gutter selects the line it shows when earlier lines wrap", () => {
    const cursors: CodeCursorPosition[] = []
    const first = "word ".repeat(60).trim()
    const view = render(
      () => <CodeEditor value={`${first}\nsecond`} height={400} ariaLabel="Editor" onCursorChange={pos => cursors.push(pos)} />,
      { size: { width: 320, height: 440 } },
    )
    try {
      const { x, y } = view.getByRole("textbox", { name: "Editor" }).bounds
      view.click({ x: x + 8, y: y + 10 + 21 * 2 + 4 })
      expect(cursors.at(-1)).toMatchObject({ line: 1, selectionLength: first.length })
    } finally {
      view.unmount()
    }
  })
})

describe("CodeDiff engine & component", () => {
  test("computes Myers line diff, inline highlights, split rows, and collapsible context folds", () => {
    const original = [
      "line 1", "line 2", "line 3", "line 4", "line 5",
      "const count = 1",
      "line 7", "line 8", "line 9", "line 10", "line 11",
    ].join("\n")
    const modified = [
      "line 1", "line 2", "line 3", "line 4", "line 5",
      "const count = 42",
      "const extra = true",
      "line 7", "line 8", "line 9", "line 10", "line 11",
    ].join("\n")

    const diff = computeLineDiff(original, modified)
    expect(diff.stats).toEqual({ additions: 2, deletions: 1, unchanged: 10 })
    const removed = diff.lines.find(l => l.kind === "removed")!
    const addedFirst = diff.lines.find(l => l.kind === "added")!
    expect(removed.text).toBe("const count = 1")
    expect(removed.highlights).toEqual([{ start: 14, end: 15 }])
    expect(addedFirst.highlights).toEqual([{ start: 14, end: 16 }])

    const inline = computeInlineDiff("const alpha = 1", "const beta = 1")
    expect(inline.oldHighlights).toEqual([{ start: 6, end: 11 }])
    expect(inline.newHighlights).toEqual([{ start: 6, end: 10 }])

    const split = buildSplitDiffRows(diff.lines)
    expect(split.some(r => r.left?.text === "const count = 1" && r.right?.text === "const count = 42")).toBe(true)
    expect(split.some(r => r.left === undefined && r.right?.text === "const extra = true")).toBe(true)

    const collapsed = collapseDiffRows(diff.lines, l => l.kind !== "context", 1, new Set())
    expect(collapsed.some(e => e.kind === "fold")).toBe(true)
    const firstFold = collapsed.find(e => e.kind === "fold")!
    const expanded = collapseDiffRows(diff.lines, l => l.kind !== "context", 1, new Set([firstFold.id]))
    expect(expanded.length).toBeGreaterThan(collapsed.length)
  })

  test("CodeDiff renders stats, switches between Unified and Split views, and expands folded hunks", () => {
    const before = Array.from({ length: 12 }, (_, i) => `const v${i + 1} = ${i + 1}`).join("\n")
    const after = before.replace("const v10 = 10", "const v10 = 999")
    const view = render(
      () => (
        <CodeDiff
          original={before}
          modified={after}
          language="typescript"
          filename="metrics.ts"
          contextLines={1}
          height={280}
        />
      ),
      { size: { width: 760, height: 320 } },
    )
    try {
      expect(view.snapshot().some(n => n.label === "metrics.ts")).toBe(true)
      expect(view.snapshot().some(n => n.label === "+1")).toBe(true)
      expect(view.snapshot().some(n => n.label === "-1")).toBe(true)

      const expandBtn = view.getByRole("button", { name: "Expand 8 unchanged lines" })
      expect(view.click(expandBtn)).toBe(true)
      expect(view.queryByRole("button", { name: "Expand 8 unchanged lines" })).toBeNull()

      const splitBtn = view.getByRole("button", { name: "Split diff" })
      expect(view.click(splitBtn)).toBe(true)
      expect(view.getByRole("button", { name: "Split diff" }).selected).toBe(true)
    } finally {
      view.unmount()
    }
  })

  test("a line too long for the diff wraps, an empty one keeps its height, and split sides are equally tall", () => {
    const long = `const list = [${Array.from({ length: 40 }, (_, i) => i).join(", ")}]`
    for (const view of ["unified", "split"] as const) {
      const app = render(
        () => <CodeDiff original={"a\nx\n\nb"} modified={`a\n${long}\n\nb`} view={view} height={300} fontSize={12} lineHeight={20} />,
        { size: { width: 600, height: 300 } },
      )
      const boundsOf = (label: string) => app.snapshot().find(node => node.label === label)!.bounds
      const added = boundsOf(`added: ${long}`)
      expect(added.height).toBeGreaterThanOrEqual(40)
      expect(boundsOf("b").y).toBe(added.y + added.height + 20)
      if (view === "split") expect(boundsOf("removed: x").height).toBe(added.height)
      app.unmount()
    }
  })

  test("a changed word is marked where the text is drawn, beside the line numbers", () => {
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => <CodeDiff original="let one = 1" modified="let one = 2" />)
    type Node = { children: readonly Node[]; spec: { props: Record<string, any> } }
    const nodes = (node: Node): Node[] => [node, ...node.children.flatMap(nodes)]
    const line = nodes(tree.root as unknown as Node).find(node => node.spec.props.accessibility?.label === "added: let one = 2")!
    const runs = line.spec.props.runs as { text: string }[]
    expect(runs.map(run => run.text).join("")).toBe("let one = 2")
    expect(runs.at(-1)!.text).toBe("2")

    const marks: number[] = []
    const canvas = { fillText() {}, fillRect: (x: number, _y: number, _w: number, _h: number, _fill: unknown, radius?: number) => { if (radius) marks.push(x) } }
    const fragments = [{ x: 0, advance: 80, source: { run: 0, start: 0, end: 10 } }, { x: 80, advance: 8, source: { run: 1, start: 10, end: 11 } }]
    line.spec.props.drawBackground(canvas, { width: 400, height: 22 }, [{ y: 0, height: 22, fragments }], 60)
    expect(marks).toEqual([140])
  })

  test("Code, CodeDiff, and CodeEditor support compiled class and classList overrides", () => {
    const [active, setActive] = createSignal(false)
    const tree = new FineTree(() => {}, () => {})
    tree.mount(() => (
      <Col>
        <Code
          code="const n = 1"
          filename="a.ts"
          copyable
          class="rounded-2xl bg-surface/85 border border-accent/50"
          classList={{ "p-2": active() }}
        />
        <Code
          variant="flush"
          code="raw"
          class="rounded-none bg-panel p-2"
        />
        <CodeDiff
          original="const a = 1"
          modified="const a = 2"
          class="rounded-2xl border border-accent/40 bg-surface/85"
        />
        <CodeEditor
          value="let x = 1"
          class="rounded-xl bg-surface/90 border border-accent/50"
          classList={{ "border border-danger": active() }}
        />
        <CodeEditor
          variant="flush"
          value="embedded"
          class="rounded-md bg-panel p-1"
        />
      </Col>
    ))

    const rootCol = tree.root.children[0]
    const [styledCode, flushCode, styledDiff, styledEditor, flushEditor] = rootCol.children

    const codeProps = styledCode.spec.props as Record<string, any>
    expect(codeProps.style.fill).toBe("surface/85")
    expect(codeProps.style.radius).toBe(16)
    expect(codeProps.style.border).toEqual({ width: 1, color: "accent/50" })

    setActive(true)
    expect((styledCode.spec.props as Record<string, any>).padding).toBe(8)

    const flushCodeProps = flushCode.spec.props as Record<string, any>
    expect(flushCodeProps.style.fill).toBe("panel")
    expect(flushCodeProps.style.radius).toBe(0)
    expect(flushCodeProps.padding).toBe(8)

    const diffProps = styledDiff.spec.props as Record<string, any>
    expect(diffProps.style.fill).toBe("surface/85")
    expect(diffProps.style.radius).toBe(16)
    expect(diffProps.style.border).toEqual({ width: 1, color: "accent/40" })

    const editorProps = styledEditor.spec.props as Record<string, any>
    expect(editorProps.style.fill).toBe("surface/90")
    expect(editorProps.style.border).toEqual({ width: 1, color: "danger" })

    const flushEditorProps = flushEditor.spec.props as Record<string, any>
    expect(flushEditorProps.style.fill).toBe("panel")
    expect(flushEditorProps.padding).toBe(4)
  })
})
