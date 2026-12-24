/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import { parseMarkdown } from "@sunglint/components/markdown/parser"
import { MarkdownView, type MarkdownImage } from "@sunglint/components/markdown/view"
import { Rect, createSignal } from "@sunglint/ui"
import { defaultFontFamily } from "@sunglint/tailwind"
import { FineTree, createLayout, layoutChildren, type HostNode, type ParagraphCache, type TextLayoutEngine } from "@sunglint/ui/host"
import { Markdown } from "../src/markdown/markdown"

const fence = "```"
const noop = () => {}

function descendants(node: HostNode): HostNode[] {
  return layoutChildren(node).flatMap(child => [child, ...descendants(child)])
}

function paragraphs(tree: FineTree) {
  return descendants(tree.root).flatMap(({ spec }) => spec.kind === "paragraph" ? [spec.props] : [])
}

test("the parser keeps nested blocks, task state, table alignment and an incomplete code fence", () => {
  const document = parseMarkdown([
    "## Result",
    "",
    "> 7. Start",
    ">    - [x] Done",
    "",
    "| Name | Count |",
    "| --- | ---: |",
    "| a &amp; b | 2 |",
    "",
    fence + "ts",
    "const value = 1",
    "# Still code",
  ].join("\n"))

  expect(document.children.map(block => block.type)).toEqual(["heading", "blockquote", "table", "code"])
  expect(document.children[1]).toMatchObject({
    children: [{
      type: "list", ordered: true, start: 7,
      children: [{ children: [{ type: "paragraph" }, { type: "list", children: [{ checked: true }] }] }],
    }],
  })
  expect(document.children[2]).toMatchObject({
    align: [null, "right"],
    children: [
      { type: "tableRow" },
      { children: [{ children: [{ type: "text", value: "a & b" }] }, { children: [{ value: "2" }] }] },
    ],
  })
  expect(document.children[3]).toMatchObject({ lang: "ts", value: "const value = 1\n# Still code" })
})

test("the view renders a parsed document with formatted text, links, tables and app-provided images", () => {
  const document = parseMarkdown([
    "# Release notes",
    "",
    "Run `build` with ***both*** flags",
    "on one line.  ",
    "See [the guide][manual] or [blocked](javascript&colon;void%280%29).",
    "",
    "<img src=x onerror=alert(1)>",
    "",
    "![Chart][chart]",
    "",
    "| Name | Count |",
    "| --- | ---: |",
    "| Build | 2 |",
    "",
    "[manual]: https://example.com/guide",
    "[chart]: ./chart.png \"Build chart\"",
  ].join("\n"))
  const tree = new FineTree(noop, noop)
  const images: MarkdownImage[] = []
  const onLink = (href: string) => { expect(href).toBe("https://example.com/guide") }
  try {
    tree.mount(() => <MarkdownView document={document} onLink={onLink}
      renderImage={(image: MarkdownImage) => {
        images.push(image)
        return <Rect id="chart" height={64} />
      }} />)
    const [heading, body, html, ...cells] = paragraphs(tree)
    expect(heading.accessibility).toEqual({ role: "heading", level: 1, label: "Release notes" })
    expect(body.runs.map(run => run.text).join("")).toBe("Run build with both flags on one line.\nSee the guide or blocked.")
    expect(body.runs).toContainEqual(expect.objectContaining({ text: "both", font: `italic 700 14px ${defaultFontFamily}` }))
    expect(body.runs).toContainEqual(expect.objectContaining({ text: "build", color: "codeString" }))
    expect(body.runs.filter(run => run.href)).toEqual([
      expect.objectContaining({ text: "the guide", href: "https://example.com/guide" }),
    ])
    expect(body.onLink).toBe(onLink)
    expect(html.runs.map(run => run.text).join("")).toBe("<img src=x onerror=alert(1)>")
    expect(cells.map(cell => cell.align)).toEqual(["left", "right", "left", "right"])
    expect(images).toEqual([{ src: "./chart.png", alt: "Chart", title: "Build chart" }])
    expect(descendants(tree.root).some(node => node.spec.props.id === "chart")).toBe(true)
  } finally {
    tree.dispose()
  }
})

test("changing streamed text closes a fence and renders the next block", () => {
  const tree = new FineTree(noop, noop)
  const partial = [fence + "ts", "const count = 1"].join("\n")
  try {
    const [text, setText] = createSignal(partial)
    tree.mount(() => <Markdown text={text()} />)
    expect(descendants(tree.root).find(node => node.spec.kind === "scroll")?.spec.props)
      .toMatchObject({ axis: "horizontal" })
    expect(paragraphs(tree)[0].runs).toContainEqual({ text: "const", color: "codeKeyword" })

    setText([partial, fence, "", "Next paragraph."].join("\n"))
    expect(paragraphs(tree).at(-1)?.runs.map(run => run.text).join("")).toBe("Next paragraph.")
  } finally {
    tree.dispose()
  }
})

test("a wrapped Markdown row stretches every cell background to the tallest cell", () => {
  const tree = new FineTree(noop, noop)
  const text: TextLayoutEngine = {
    measureText: (_, value) => value.length * 8,
    prepareText() { throw new Error("Expected only paragraphs in the table.") },
    wrapEditorText: () => [],
    prepareParagraph(_, props, revision) {
      const value = props.runs.map(run => run.text).join("")
      const idealWidth = value.length * 8
      const cache: ParagraphCache = {
        text: value, font: "14px sans-serif", runs: props.runs, revision,
        whiteSpace: "pre-wrap", direction: "ltr", idealWidth,
        wrap(width, { lineHeight = 22 }) {
          cache.wrapped = { width, lineHeight, height: Math.ceil(idealWidth / Math.max(width, 1)) * lineHeight,
            maxLines: Infinity, overflow: "clip", lines: [] }
          return true
        },
      }
      return cache
    },
  }
  try {
    tree.mount(() => <Markdown text={[
      "| A | B |", "| --- | --- |", "| Short | A longer cell with multiple words that wrap. |",
    ].join("\n")} />)
    const layout = createLayout(0, tree.dirtyPaint, text)
    const { height } = layout.measureRoot(tree.root, 160)
    layout.placeRoot(tree.root, height)
    const [, , short, tall] = descendants(tree.root).filter(node => node.spec.kind === "grid-cell")
    expect(tall.measuredHeight).toBeGreaterThan(short.measuredHeight)
    expect(short.bounds).toMatchObject({ y: tall.bounds.y, height: tall.bounds.height })
    expect(short.layoutChildren[0].bounds.y).toBe(tall.layoutChildren[0].bounds.y)
  } finally {
    tree.dispose()
  }
})
