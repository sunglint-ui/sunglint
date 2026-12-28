/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import {
  extractMarkdownBlockAnchors,
  findBlockAnchorForLine,
} from "@sunglint/components"
import { render } from "../../../packages/testing/src"
import { MarkdownApp, type MarkdownAppController } from "../src/app"
import { parseMarkdownFast } from "../src/fast-markdown"
import {
  createScrollSyncGuard,
  findDocumentMatches,
  lineForPreviewScrollRatio,
} from "../src/document-sync"

describe("Phase 4: in-document search and split scroll sync primitives", () => {
  test("findDocumentMatches returns exact UTF-16 offsets, 1-based lines, and respects maxMatches cap", () => {
    const source = [
      "# Alpha Section",
      "",
      "The alpha engine parses Alpha text fast.",
      "Another line.",
      "Final ALPHA match.",
    ].join("\n")

    const res = findDocumentMatches(source, "alpha")
    expect(res.truncated).toBe(false)
    expect(res.matches).toHaveLength(4)
    expect(res.matches.map(m => m.line)).toEqual([1, 3, 3, 5])
    for (const m of res.matches) {
      expect(source.slice(m.start, m.end).toLowerCase()).toBe("alpha")
      const expectedLine = source.slice(0, m.start).split("\n").length
      expect(m.line).toBe(expectedLine)
    }

    const capped = findDocumentMatches(source, "alpha", 2)
    expect(capped.truncated).toBe(true)
    expect(capped.matches).toHaveLength(2)

    expect(findDocumentMatches(source, "   ")).toEqual({ matches: [], truncated: false })
  })

  test("extractMarkdownBlockAnchors and findBlockAnchorForLine map source lines in O(log B)", () => {
    const md = [
      "# Intro",
      "",
      "First paragraph line 3.",
      "",
      "## Details",
      "",
      "```ts",
      "const x = 1",
      "const y = 2",
      "```",
      "",
      "| A | B |",
      "| - | - |",
      "| 1 | 2 |",
    ].join("\n")

    const doc = parseMarkdownFast(md)
    const anchors = extractMarkdownBlockAnchors(doc)
    expect(anchors.length).toBeGreaterThanOrEqual(5)
    for (let i = 1; i < anchors.length; i++) {
      expect(anchors[i].startLine).toBeGreaterThanOrEqual(anchors[i - 1].startLine)
    }

    expect(findBlockAnchorForLine(anchors, 1)?.key).toBe(anchors[0].key)
    expect(findBlockAnchorForLine(anchors, 5)?.startLine).toBe(5)
    expect(findBlockAnchorForLine(anchors, 8)?.startLine).toBe(7)
    expect(findBlockAnchorForLine(anchors, 999)?.key).toBe(anchors[anchors.length - 1].key)

    expect(lineForPreviewScrollRatio(anchors, 0)).toBe(1)
    expect(lineForPreviewScrollRatio(anchors, 1)).toBe(anchors[anchors.length - 1].startLine)
    expect(lineForPreviewScrollRatio(anchors, Number.NaN)).toBe(1)
    expect(lineForPreviewScrollRatio([], 0.5)).toBe(1)
  })

  test("createScrollSyncGuard prevents bidirectional ping-pong during cooldown and resets cleanly", () => {
    const guard = createScrollSyncGuard(150)
    expect(guard.owner(1000)).toBe("idle")
    expect(guard.tryAcquire("editor", 1000)).toBe(true)
    expect(guard.owner(1050)).toBe("editor")
    // Opposite origin is suppressed during cooldown
    expect(guard.tryAcquire("preview", 1050)).toBe(false)
    // Same origin extends cooldown cleanly
    expect(guard.tryAcquire("editor", 1100)).toBe(true)
    expect(guard.tryAcquire("preview", 1200)).toBe(false)
    // Once cooldown expires, opposite origin can acquire
    expect(guard.tryAcquire("preview", 1260)).toBe(true)
    expect(guard.owner(1260)).toBe("preview")
    expect(guard.tryAcquire("editor", 1300)).toBe(false)
    guard.reset()
    expect(guard.owner(1300)).toBe("idle")
    expect(guard.tryAcquire("editor", 1300)).toBe(true)
  })

  test("MarkdownApp opens Find bar via controller/button, counts & steps matches, and toggles Split Sync", () => {
    let ctrl: MarkdownAppController | undefined
    const app = render(() => (
      <MarkdownApp onController={c => { ctrl = c }} />
    ))
    try {
      expect(ctrl).toBeDefined()
      expect(app.click(app.getByRole("tab", { name: "Split View" }))).toBe(true)
      // Split mode displays the bidirectional Sync toggle
      const syncBtn = app.getByRole("button", { name: "Disable scroll sync" })
      expect(app.click(syncBtn)).toBe(true)
      expect(app.getByRole("button", { name: "Enable scroll sync" })).toBeDefined()
      expect(app.click(app.getByRole("button", { name: "Enable scroll sync" }))).toBe(true)

      // Open Find bar via toolbar button and search for "Sunglint"
      expect(app.click(app.getByRole("button", { name: "Find in document" }))).toBe(true)
      const findInput = app.getByRole("textbox", { name: "Find in document" })
      expect(findInput).toBeDefined()
      expect(app.click(findInput)).toBe(true)
      expect(app.typeText("Sunglint")).toBe(true)

      const snapAfterType = app.snapshot()
      expect(snapAfterType.some(n => /^1 \/ [1-9]\d*/.test(n.label))).toBe(true)

      // Step to next match
      const nextBtn = app.getByRole("button", { name: "Next match" })
      expect(app.click(nextBtn)).toBe(true)
      expect(app.snapshot().some(n => /^2 \/ [1-9]\d*/.test(n.label))).toBe(true)

      // Step back to previous match
      const prevBtn = app.getByRole("button", { name: "Previous match" })
      expect(app.click(prevBtn)).toBe(true)
      expect(app.snapshot().some(n => /^1 \/ [1-9]\d*/.test(n.label))).toBe(true)

      // Close Find bar
      const closeBtn = app.getByRole("button", { name: "Close search" })
      expect(app.click(closeBtn)).toBe(true)
      expect(app.queryByRole("textbox", { name: "Find in document" })).toBeNull()
    } finally {
      app.unmount()
    }
  })
})
