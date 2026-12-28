/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { Rect, createSignal } from "@sunglint/ui"
import type { HostNode } from "@sunglint/ui/host"
import { Markdown, createHeadingSlugger, mathPlugin, mermaidPlugin, type MarkdownPlugin } from "../src/index"
import { render } from "../../testing/src"
import { DocumentSelection } from "../../ui/src/text/document-selection"
import { ParagraphSelection } from "../../ui/src/text/paragraph-selection"
import { prepareParagraph } from "../../ui/src/text/inline-box"
import { headlessText } from "../../testing/src/text"

const fence = "```"
const size = { width: 700, height: 900 }

describe("formulas in Markdown", () => {
  test("a fraction stays in its sentence", () => {
    const app = render(() => <Markdown text={"The slope is $\\frac{a}{b}$, as shown."} plugins={[mathPlugin]} />, { size })
    const plain = render(() => <Markdown text={"The slope is a, as shown."} />, { size })
    const sentence = app.getByLabel("The slope is \\frac{a}{b}, as shown.")
    expect(sentence.bounds.height).toBeGreaterThan(plain.getByLabel("The slope is a, as shown.").bounds.height)
    expect(sentence.bounds.height).toBeLessThan(2 * plain.getByLabel("The slope is a, as shown.").bounds.height)
    expect(app.queryAllByRole("img")).toHaveLength(0)
    app.unmount()
    plain.unmount()
  })

  test("a heading with a formula or an image is still a heading", () => {
    const app = render(() => <Markdown text={"## About $\\sqrt{x}$ here\n\n### Logo ![mark](a.png) end"} plugins={[mathPlugin]}
      renderImage={() => <Rect width={20} height={20} />} />, { size })
    expect(app.queryAllByRole("heading").map(node => [node.level, node.label])).toEqual([[2, "About \\sqrt{x} here"], [3, "Logo mark end"]])
    app.unmount()
  })

  test("a selected sentence is copied with the formula's source, without extra lines", () => {
    const runs = [{ text: "If " }, ...mathPlugin.inlineMath!("\\frac{a}{b}", {
      fontFamily: "sans-serif", codeFontFamily: "monospace", fontSize: 14, weight: 400, bold: false, italic: false,
    }), { text: " is small." }]
    expect(runs[1].box).toBeDefined()
    const props = { runs, whiteSpace: "pre-wrap" as const }, cache = prepareParagraph(headlessText, undefined, props, 0)
    cache.wrap(400, props)
    const selection = new ParagraphSelection(() => ({ cache, size: { width: 400, height: cache.wrapped!.height }, align: undefined }), headlessText.measureText)
    const block = { node: {} as HostNode, selection, ordinal: 0 }, text = selection.textRange()!
    const copy = (from: number, to: number) => {
      const document = new DocumentSelection()
      document.select([block], { block, offset: from }, { block, offset: to })
      return document.copy()
    }
    expect(copy(0, text.end)).toBe("If \\frac{a}{b} is small.")
    expect(copy(0, 4)).toBe("If \\frac{a}{b}")
    expect(copy(1, 3)).toBe("f ")
    expect(copy(text.end - 6, text.end)).toBe("small.")
  })

  test("text added after a formula keeps the drawing", () => {
    const style = { fontFamily: "a", codeFontFamily: "b", fontSize: 14, weight: 400, bold: false, italic: false }
    expect(mathPlugin.inlineMath!("\\frac{1}{2}", style)[0].box).toBe(mathPlugin.inlineMath!("\\frac{1}{2}", { ...style })[0].box!)
    expect(mathPlugin.inlineMath!("\\frac{1}{2}", { ...style, fontSize: 20 })[0].box).not.toBe(mathPlugin.inlineMath!("\\frac{1}{2}", style)[0].box!)
  })
})

describe("Markdown plugins", () => {
  const text = `Inline $\\frac{a}{b}$.\n\n$$\nx^2\n$$\n\n${fence}mermaid\nflowchart LR\nA --> B\n${fence}`

  test("content without a plugin shows its source", () => {
    const app = render(() => <Markdown text={text} />, { size })
    const labels = app.snapshot().map(node => node.label).join("\n")
    expect(labels).toContain("Inline $\\frac{a}{b}$.")
    expect(labels).toContain("x^2")
    expect(labels).toContain("A --> B")
    expect(app.queryAllByRole("img")).toHaveLength(0)
    app.unmount()
  })

  test("each plugin draws its own content, and can be turned on later", () => {
    const [plugins, setPlugins] = createSignal<readonly MarkdownPlugin[]>([mathPlugin])
    const app = render(() => <Markdown text={text} plugins={plugins()} />, { size })
    expect(app.queryAllByRole("img")).toHaveLength(1)
    setPlugins([mathPlugin, mermaidPlugin])
    app.flush()
    expect(app.queryAllByRole("img").length).toBeGreaterThanOrEqual(2)
    setPlugins([])
    app.flush()
    expect(app.queryAllByRole("img")).toHaveLength(0)
    app.unmount()
  })

  test("an app can bring its own plugin", () => {
    const plugin: MarkdownPlugin = { languages: ["shout"], Block: props => <Rect height={10} accessibility={{ role: "img", label: props.code.toUpperCase() }} /> }
    const app = render(() => <Markdown text={`${fence}Shout\nhello\n${fence}`} plugins={[plugin]} />, { size })
    expect(app.getByRole("img").label).toBe("HELLO")
    app.unmount()
  })

  test("the Markdown view reaches neither the diagrams nor the formulas", () => {
    const seen = new Set<string>(), queue = [resolve(import.meta.dir, "../src/markdown/markdown.tsx")]
    for (const file of queue) {
      if (seen.has(file)) continue
      seen.add(file)
      const source = readFileSync(file, "utf8")
      for (const [, path] of source.matchAll(/^(?:import|export)\s+(?!type\b)[^"]*?from\s+"(\.[^"]+)"/gm)) {
        const base = resolve(dirname(file), path)
        const found = [base + ".ts", base + ".tsx", base + "/index.ts"].find(name => { try { return Boolean(readFileSync(name)) } catch { return false } })
        if (found) queue.push(found)
      }
    }
    expect(seen.size).toBeGreaterThan(8)
    expect([...seen].filter(file => /\/diagram\/|latex|math-plugin/.test(file))).toEqual([])
  })
})

test("heading anchors are unique even when a heading spells out a number", () => {
  for (const headings of [["foo", "foo", "foo-1"], ["foo-1", "foo", "foo", "foo"], ["a", "a-1", "a-1", "a", "a-1-1"]]) {
    const slug = createHeadingSlugger(), slugs = headings.map(slug)
    expect(new Set(slugs).size).toBe(headings.length)
    expect(slugs[0]).toBe(headings[0])
  }
})
