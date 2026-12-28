import { describe, expect, test } from "bun:test"
import { EditorTextLayout, type EditorTextServices } from "@sunglint/ui"
import { TextFieldCore } from "../src/text-field-core"

const lineHeight = 20, padY = 6, size = { width: 420, height: 300 }

/** Breaks at spaces, so a row holds fewer characters than the estimate assumes. */
const services: EditorTextServices = {
  measureText: (_font, value) => value.length * 8,
  wrapEditorText(text, width) {
    const max = Math.max(4, Math.floor(width / 8)), breaks: { end: number; hyphen: boolean }[] = []
    for (let from = 0; from < text.length;) {
      let end = Math.min(text.length, from + max)
      if (end < text.length) {
        const space = text.lastIndexOf(" ", end - 1)
        if (space > from) end = space + 1
      }
      breaks.push({ end, hyphen: false })
      from = end
    }
    return breaks.length > 1 ? breaks : []
  },
}

function random(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
}

function longText(next: () => number, paragraphs: number): string {
  const lines: string[] = []
  for (let i = 0; i < paragraphs; i++) {
    const words = next() < 0.25 ? 0 : Math.floor(next() * 40)
    lines.push(Array.from({ length: words }, () => "x".repeat(1 + Math.floor(next() * 18))).join(" "))
  }
  return lines.join("\n")
}

function field(initial: string) {
  let text = initial, width = size.width
  const core = new TextFieldCore({
    multiline: true, wrap: () => true, value: () => text, onChange: next => { text = next },
    disabled: () => false, readOnly: () => false, label: () => "text", font: () => "13px monospace",
    lineHeight: () => lineHeight, padX: () => 10, padY: () => padY,
  })
  core.connect({ text: services, clientBounds: () => ({ x: 0, y: 0, ...size }), isFocused: () => true, registerFocus: () => ({ focus() {}, dispose() {}, disconnect() {} }) } as never)
  const draw = () => core.resolveLayout(services, width, size.height)
  draw()
  return { core, draw, resize(next: number) { width = next }, get text() { return text } }
}

/** Every row of the text at this width, from a layout that estimates nothing. */
function exactRows(text: string, width: number): readonly number[] {
  return new EditorTextLayout(text, "13px monospace", lineHeight, services, width - 20).lines.map(line => line.start)
}

describe("scrolling a wrapped file over 64 KB", () => {
  const next = random(41)
  const text = longText(next, 1400), rows = exactRows(text, size.width)
  const contentHeight = rows.length * lineHeight, end = contentHeight - (size.height - padY * 2)
  /** Exact scroll position of what is at the top of the view. */
  const position = (view: ReturnType<typeof field>) => {
    const { layout, scrollY } = view.draw()
    const row = Math.floor(scrollY / lineHeight + 1e-6)
    return rows.indexOf(layout.lineAt(row).start) * lineHeight + scrollY - row * lineHeight
  }

  test("a wheel step moves the text by exactly its distance, also into parts never shown", () => {
    expect(text.length).toBeGreaterThan(65_536)
    for (let run = 0; run < 12; run++) {
      const view = field(text)
      view.core.setScrollY(next() * end)
      let at = position(view)
      for (let step = 0; step < 220; step++) {
        const delta = (next() < 0.75 ? -1 : 1) * Math.round(next() * 160)
        view.core.handleWheel(delta)
        const now = position(view)
        expect(now).toBeCloseTo(Math.max(0, Math.min(end, at + delta)), 3)
        at = now
      }
    }
  })

  test("a small scrollbar step never moves the text the other way", () => {
    const view = field(text)
    view.core.setScrollY(end * 0.8)
    let at = position(view)
    for (let step = 0; step < 900; step++) {
      view.core.setScrollY(view.core.scrollY - 45)
      const now = position(view)
      expect(now).toBeCloseTo(Math.max(0, at - 45), 3)
      at = now
    }
  })

  test("both ends stay reachable, from anywhere", () => {
    const view = field(text)
    for (let step = 0; step < 30; step++) {
      view.core.setScrollY(1e9)
      expect(position(view)).toBeCloseTo(end, 3)
      view.core.setScrollY(next() * view.core.scrollMetrics().maxOffset)
      position(view)
      view.core.setScrollY(0)
      expect(position(view)).toBe(0)
      view.core.setScrollY(next() * view.core.scrollMetrics().maxOffset)
      position(view)
    }
  })

  test("drawing again changes nothing, and a new width keeps the text at the top", () => {
    const view = field(text)
    for (let step = 0; step < 25; step++) {
      view.core.setScrollY(next() * end * 0.9 + 1)
      view.resize(260 + Math.floor(next() * 300))
      const before = view.draw()
      const again = view.draw()
      expect(again.scrollY).toBe(before.scrollY)
      const top = before.layout.lineAt(Math.floor(before.scrollY / lineHeight)).start
      view.resize(260 + Math.floor(next() * 300))
      const after = view.draw(), row = after.layout.lineAt(Math.floor(after.scrollY / lineHeight + 1e-6))
      expect(row.start).toBeLessThanOrEqual(top)
      expect(row.end).toBeGreaterThanOrEqual(top)
    }
  })

  test("the arrow keys walk through every row upwards, and the caret stays in view", () => {
    const view = field(text)
    view.core.setSelection(text.length, text.length)
    let row = rows.length - 1
    for (let step = 0; step < 1500 && row > 0; step++) {
      view.core.handleKeyDown({ key: "ArrowUp", preventDefault() {}, stopPropagation() {} } as never)
      const { caret, layout, scrollY } = view.draw()
      row--
      expect(layout.lineAt(caret.line).start).toBe(rows[row])
      expect(caret.y).toBeGreaterThanOrEqual(scrollY - 1e-3)
      expect(caret.y + lineHeight).toBeLessThanOrEqual(scrollY + size.height - padY * 2 + 1e-3)
    }
  })

  test("jumping to a line puts that line at the top", () => {
    const view = field(text)
    const starts = [0]
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1)
    for (let step = 0; step < 60; step++) {
      const line = Math.floor(next() * (starts.length - 60))
      view.core.scrollToLine(line + 1)
      expect(position(view)).toBeCloseTo(rows.indexOf(starts[line]) * lineHeight, 3)
    }
  })
})
