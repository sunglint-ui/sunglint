import { expect, test } from "bun:test"
import { Col, Row, Text, type Child } from "../src"
import { FineTree, createScene, type ParagraphCache, type TextCache } from "../src/host"
import { headlessResources } from "../../testing/src/resources"
import { headlessText } from "../../testing/src/text"
import { createHeadlessSceneBackend } from "../../testing/src/wasm"
import { noInput, random, tablePresenter } from "./harness"

/**
 * Lay out `view` with labels whose text is the width they need, and return for each the width it was given last.
 * Real fonts give widths such as 31.87204885482788, which no 32-bit number holds.
 */
function offered(view: () => Child): Map<string, number> {
  const widths = new Map<string, number>()
  const measured = <Cache extends TextCache | ParagraphCache>(cache: Cache, text: string): Cache => {
    const line = { text, y: 0, height: 20, baseline: 15, fragments: [], direction: "ltr", width: Number(text), left: 0, right: Number(text) }
    return Object.assign({ ...cache }, {
      idealWidth: Number(text), fitWidth: undefined,
      widthAtMost: (limit: number) => Math.min(limit, Number(text)),
      wrap(this: { wrapped: unknown }, width: number, props: unknown, maxLines?: number) {
        widths.set(text, width)
        const own = typeof props === "object" ? props as object : { maxLines }
        this.wrapped = { width, lineHeight: 20, maxLines: Infinity, overflow: "clip", ...own, height: 20, lines: [line] }
        return true
      },
    }) as Cache
  }
  let pending: ((now: number) => void) | undefined
  const tree = new FineTree()
  const backend = createHeadlessSceneBackend()
  const scene = createScene({
    ...headlessResources(), viewTree: tree, sharedBackend: backend, presenter: tablePresenter(), connectInput: noInput,
    text: {
      ...headlessText,
      prepareText: (_previous, props, revision) => measured(headlessText.prepareText(undefined, props, revision), props.text),
      prepareParagraph: (_previous, props, revision) => measured(headlessText.prepareParagraph(undefined, props, revision), props.runs[0].text),
    },
    viewport: () => ({ width: 4000, height: 2000, scale: 2 }),
    requestFrame(callback) { pending = callback; return () => { pending = undefined } },
    onError(error) { throw error },
  })
  try {
    tree.mount(view)
    pending!(0)
    return widths
  } finally {
    scene.dispose()
    backend.dispose()
  }
}

test("a label in padded, nested boxes that take their size from it is never given less than it needs", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const next = random(seed)
    const label = (): Child => {
      const text = String(1 + next() * 300)
      let view: Child = Text({ text, ...(next() < 0.5 ? { maxLines: 1, overflow: "ellipsis" as const } : {}) })
      for (let depth = Math.floor(next() * 4); depth > 0; depth--) {
        const box = next() < 0.5 ? Row : Col
        view = box({ padding: Math.floor(next() * 48) / 4, children: [view] })
      }
      return view
    }
    const widths = offered(() => Row({ gap: Math.floor(next() * 12), children: Array.from({ length: 6 }, label) }))
    expect(widths.size).toBeGreaterThan(0)
    for (const [text, width] of widths) expect({ seed, needs: Number(text), fits: width >= Number(text), width }).toMatchObject({ fits: true })
  }
})
