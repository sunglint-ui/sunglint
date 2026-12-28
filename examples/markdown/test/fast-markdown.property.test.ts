import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { parseMarkdown, type MarkdownDocument } from "@sunglint/components/markdown/parser"
import { parseInlinesFast, parseMarkdownFast, parseMarkdownIncremental } from "../src/fast-markdown"
import { createStreamingMarkdownSession } from "../src/streaming-parser"

function random(seed: number) {
  return () => {
    seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) | 0
    return (seed >>> 0) / 2 ** 32
  }
}

const lines = [
  "text here", "para **bold** x", "", "", "", "# head", "- item", "- [ ] todo", "  - sub", "    - deeper", "1. one", "   more of one",
  "> quote", "> - in quote", "```js", "```", "  ```", "code()", "$$", "x^2", "$$ y $$", "| a | b |", "|---|---|", "| 1 | 2 |", "---", "key: value",
  "===", "    indented", "[^1]: note", "[a]: http://x.y", "<details>", "<summary>S</summary>", "</details>", "~~~", "  more", "\t", "word\r",
]
const typed = ["a", "\n", "\n\n", "-", "- ", "#", "`", "```", "```\n", "$", "$$\n", ">", " ", "|", "=", "---\n", "    ", "~", "k: v\n", "[^1]: "]

/** What the parser recognised, without positions and the details only one parser records. */
function structure(document: MarkdownDocument): unknown {
  const clean = (node: any): any => {
    if (Array.isArray(node)) return node.map(clean)
    if (!node || typeof node !== "object") return node
    return Object.fromEntries(Object.entries(node)
      .filter(([key, value]) => !["position", "label", "referenceType", "spread"].includes(key) && value != null)
      .map(([key, value]) => [key, clean(value)]).sort(([a], [b]) => (a as string) < (b as string) ? -1 : 1))
  }
  return clean(document.children)
}

describe("the fast parser", () => {
  test("after any edit, the incremental result equals a full parse", () => {
    const next = random(7), pick = <T,>(from: readonly T[]) => from[Math.floor(next() * from.length)]
    for (let run = 0; run < 3000; run++) {
      let source = Array.from({ length: 3 + Math.floor(next() * 22) }, () => pick(lines)).join("\n")
      let document = parseMarkdownFast(source)
      for (let edit = 0; edit < 6; edit++) {
        const start = Math.floor(next() * (source.length + 1))
        const removedLength = next() < 0.45 ? Math.min(source.length - start, 1 + Math.floor(next() * (next() < 0.2 ? 60 : 5))) : 0
        const inserted = removedLength > 0 && next() < 0.7 ? "" : pick(typed)
        const changed = source.slice(0, start) + inserted + source.slice(start + removedLength)
        const given = next() < 0.5 ? { start, removedLength, insertedLength: inserted.length } : undefined
        const incremental = parseMarkdownIncremental(document, source, changed, given)
        if (!Bun.deepEquals(incremental, parseMarkdownFast(changed), true)) {
          throw new Error(`wrong after ${JSON.stringify({ source, changed })}`)
        }
        source = changed
        document = incremental
      }
    }
  })

  test("text typed into the blank lines at the start is kept", () => {
    const before = "\n\ntext", after = "a\n\ntext"
    expect(parseMarkdownIncremental(parseMarkdownFast(before), before, after)).toEqual(parseMarkdownFast(after))
  })

  test("an edit in the middle of a long file keeps the blocks before it and parses only its neighbours", () => {
    const front = "---\ntitle: long\n---\n\n"
    for (const head of ["", front]) {
      const source = head + Array.from({ length: 4000 }, (_, i) => `## Part ${i}\n\nSome text of part ${i}.\n\n- one\n- two\n`).join("\n")
      const document = parseMarkdownFast(source), at = source.indexOf("Some text of part 2000") + 4
      const changed = source.slice(0, at) + "!" + source.slice(at)
      const incremental = parseMarkdownIncremental(document, source, changed)
      expect(incremental).toEqual(parseMarkdownFast(changed))
      const kept = document.children.filter((block, i) => block === incremental.children[i]).length
      expect(kept).toBeGreaterThan(5990)
      // The rest moves by one character, and shares its content.
      const last = document.children.length - 1
      expect((incremental.children[last] as any).children[0].children[0].children).toBe((document.children[last] as any).children[0].children[0].children)
    }
  })

  test("nested lists, code in a list item and strong emphasis match the exact parser", () => {
    for (const source of [
      "- a\n  - b\n    - c\n- d", "1. a\n   - b\n2. c", "- a\n\n  second paragraph\n- b", "- run this\n  ```js\n  a()\n\n  b()\n  ```\n- next",
      "***x*** and **a *b*** end", "- a\n- b\n\ntext", "* a\n* b\n\n  - c",
    ]) expect({ source, blocks: structure(parseMarkdownFast(source)) }).toEqual({ source, blocks: structure(parseMarkdown(source)) })
  })

  test("a document that arrives in pieces ends as the same document", () => {
    const next = random(19), pick = <T,>(from: readonly T[]) => from[Math.floor(next() * from.length)]
    for (let run = 0; run < 2500; run++) {
      const source = Array.from({ length: 3 + Math.floor(next() * 40) }, () => pick(lines)).join("\n")
      const session = createStreamingMarkdownSession()
      for (let at = 0; at < source.length;) {
        const size = 1 + Math.floor(next() * 40)
        session.push(source.slice(at, at + size), next() < 0.3)
        at += size
      }
      session.finish()
      const streamed = session.snapshot().document
      if (!Bun.deepEquals(streamed.children, parseMarkdownFast(source).children, true)) throw new Error(`differs for ${JSON.stringify(source)}`)
    }
  })

  test("a front matter fence inside a quote or a list at the start is not front matter", () => {
    for (const source of ["> ---\n> a: b\n> ---\n", "- ---\n  a: b\n  ---\n"]) {
      expect(JSON.stringify(parseMarkdownFast(source))).not.toContain("yaml")
    }
  })

  test("openers that are never closed cost linear time", () => {
    for (const unit of ["*a ", "**a", "~~a ", "[a](", "[", "_a ", "![a", "`a``"]) {
      const cost = (count: number) => {
        const text = unit.repeat(count)
        let best = Infinity
        for (let i = 0; i < 3; i++) {
          const from = performance.now()
          parseInlinesFast(text)
          best = Math.min(best, performance.now() - from)
        }
        return best
      }
      cost(2000)
      // 100,000 openers took minutes when every one of them searched the rest of the text.
      expect(cost(100_000)).toBeLessThan(500)
    }
  })

  test("the structure of this repository's documents matches the exact parser", () => {
    const root = resolve(import.meta.dir, "../../..")
    let same = 0, all = 0
    for (const path of new Bun.Glob("docs/**/*.md").scanSync({ cwd: root })) {
      const source = readFileSync(resolve(root, path), "utf8")
      const kinds = (document: MarkdownDocument) => document.children.map(block => block.type).join()
      all++
      if (kinds(parseMarkdownFast(source)) === kinds(parseMarkdown(source))) same++
    }
    expect(all).toBeGreaterThan(50)
    expect(same / all).toBeGreaterThan(0.95)
  })
})
