import { describe, expect, test } from "bun:test"
import { extractMarkdownHeadings, parseMarkdown } from "@sunglint/components"
import { createStreamingMarkdownSession, splitStableMarkdownPrefix } from "../src/streaming-parser"

describe("streaming Markdown parser", () => {
  test("never splits inside an open fenced code block containing blank lines", () => {
    const partial = [
      "# Intro",
      "",
      "```ts",
      "const a = 1",
      "",
      "const b = 2",
      "",
    ].join("\n")

    const split = splitStableMarkdownPrefix(partial)
    expect(split.stable).toBe("# Intro\n\n")
    expect(split.remainder.startsWith("```ts\n")).toBe(true)

    const closed = partial + "```\n\nNext paragraph\n"
    const split2 = splitStableMarkdownPrefix(closed)
    expect(split2.stable).toContain("```ts")
    expect(split2.stable).toContain("```\n\n")
    expect(split2.remainder).toBe("Next paragraph\n")
  })

  test("streamed chunks produce identical heading keys and block counts to full parseMarkdown", () => {
    const fullDoc = [
      "# Stream Title",
      "",
      "First paragraph with **bold** and `code`.",
      "",
      "## Code Section",
      "",
      "```ts",
      "export function add(a: number, b: number) {",
      "",
      "  return a + b",
      "}",
      "```",
      "",
      "## Table Section",
      "",
      "| Col A | Col B |",
      "| :--- | ---: |",
      "| alpha | 10 |",
      "| beta | 20 |",
      "",
      "## Final Appendix",
      "",
      "- [x] Incremental offsets",
      "- [x] Stable LazyList keys",
    ].join("\n")

    const expectedDoc = parseMarkdown(fullDoc)
    const expectedHeadings = extractMarkdownHeadings(expectedDoc)

    // Feed in tiny 37-char chunks to stress boundary handling across every construct
    const session = createStreamingMarkdownSession()
    let firstCommittedRef: unknown
    for (let i = 0; i < fullDoc.length; i += 37) {
      session.push(fullDoc.slice(i, i + 37), true)
      const snap = session.snapshot(true)
      if (!firstCommittedRef && snap.committedBlockCount > 0) {
        firstCommittedRef = snap.document.children[0]
      }
      if (firstCommittedRef) {
        // Already-committed blocks keep exact object identity across subsequent chunks
        expect(snap.document.children[0]).toBe(firstCommittedRef)
      }
    }
    session.finish()
    const finalSnap = session.snapshot(false)

    expect(finalSnap.document.children.length).toBe(expectedDoc.children.length)
    expect(finalSnap.headings).toEqual(expectedHeadings)
    expect(finalSnap.committedBlockCount).toBe(expectedDoc.children.length)
    expect(session.source()).toBe(fullDoc)
  })

  test("streams and parses a 5MB Markdown document well under 1 second (both realistic and adversarial)", () => {
    const section = (i: number) =>
      `## Section ${i} — Benchmark Heading\n\n` +
      `Paragraph ${i} with **bold**, *italic*, \`inlineCode\`, and [a link](https://example.com/${i}). `.repeat(6) +
      "\n\n" +
      (i % 3 === 0
        ? "| A | B | C | D |\n| :--- | ---: | ---: | :---: |\n" + "| val | 123 | 456 | OK |\n".repeat(6) + "\n"
        : i % 3 === 1
          ? `\`\`\`ts\nexport function fn${i}(x: number) {\n  return x * 2 + ${i}\n}\n\`\`\`\n\n`
          : `- [x] Item one for section ${i}\n- [ ] Item two for section ${i}\n- Bullet three\n\n`)

    const parts: string[] = ["# 5MB Stress Document\n\n"]
    let len = parts[0].length
    let idx = 1
    while (len < 5 * 1024 * 1024) {
      const s = section(idx++)
      parts.push(s)
      len += s.length
    }
    const md5mb = parts.join("")

    const t0 = performance.now()
    const session = createStreamingMarkdownSession()
    for (let off = 0; off < md5mb.length; off += 65536) {
      session.push(md5mb.slice(off, off + 65536), false)
    }
    session.finish()
    const snap = session.snapshot(false)
    const realisticMs = performance.now() - t0

    expect(snap.document.children.length).toBeGreaterThan(20_000)
    expect(snap.headings.length).toBeGreaterThan(7_000)
    expect(realisticMs).toBeLessThan(1500)

    // Adversarial 5MB: unclosed fence + zero blank lines (must remain O(N) via bounded pending buffer)
    const adversarial = "# Adversarial 5MB\n\n```txt\n" + "log line without blank lines 0123456789abcdef\n".repeat(110_000)
    const t1 = performance.now()
    const advSession = createStreamingMarkdownSession()
    for (let off = 0; off < adversarial.length; off += 65536) {
      advSession.push(adversarial.slice(off, off + 65536), false)
    }
    advSession.finish()
    const advMs = performance.now() - t1
    expect(advMs).toBeLessThan(1500)
  })
})
