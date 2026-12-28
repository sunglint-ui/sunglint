/** @jsxImportSource @sunglint/ui */
import { describe, expect, test } from "bun:test"
import { Col, Paragraph, createMemo, createSignal, type InlineBox } from "../src/index"
import { prepareParagraph, placedBoxes } from "../src/text/inline-box"
import { render } from "../../testing/src"
import { headlessText } from "../../testing/src/text"

function box(width: number, ascent: number, descent: number, drawn: { x: number; baseline: number }[] = []): InlineBox {
  return { measure: () => ({ width, ascent, descent }), draw: (_canvas, x, baseline) => { drawn.push({ x, baseline }) } }
}

describe("a drawing in a line of text", () => {
  test("a drawing keeps the sentence on its line and a full stop next to it", () => {
    const drawn: { x: number; baseline: number }[] = []
    const formula = box(30, 20, 14, drawn)
    const app = render(() => <Col width={400}><Paragraph runs={[{ text: "The value " }, { text: "a/b", box: formula }, { text: ". It is short." }]} /></Col>)
    const text = app.snapshot().find(node => node.label === "The value a/b. It is short.")!
    expect(text.bounds.height).toBeLessThan(40)
    expect(drawn).toHaveLength(1)
    expect(drawn[0].x).toBeGreaterThan(50)
    app.unmount()
  })

  test("a drawing wider than the paragraph is its source, and a drawing again when there is room", () => {
    const wide = [{ text: "see " }, { text: "a+b+c+d+e+f", box: box(200, 10, 5) }], props = { runs: wide }
    const cache = prepareParagraph(headlessText, undefined, props, 1)
    const shown = () => cache.wrapped!.lines.flatMap(line => line.fragments.map(fragment => fragment.text)).join("")
    cache.wrap(120, props)
    expect(placedBoxes(cache)).toEqual([])
    expect(shown().replaceAll(" ", "")).toBe("seea+b+c+d+e+f")
    cache.wrap(400, props)
    expect(placedBoxes(cache)).toHaveLength(1)
    expect(shown()).not.toContain("a+b")
    cache.wrap(120, props)
    expect(placedBoxes(cache)).toEqual([])
  })

  test("the paragraph is laid out again for another drawing, not for the same one", () => {
    const formula = box(30, 10, 5), props = { runs: [{ text: "x " }, { text: "f", box: formula }] }
    const cache = prepareParagraph(headlessText, undefined, props, 1)
    expect(prepareParagraph(headlessText, cache, { runs: props.runs.map(run => ({ ...run })) }, 1)).toBe(cache)
    expect(prepareParagraph(headlessText, cache, { runs: [props.runs[0], { text: "f", box: box(60, 10, 5) }] }, 1)).not.toBe(cache)
    expect(prepareParagraph(headlessText, cache, props, 2)).not.toBe(cache)
    expect(prepareParagraph(headlessText, cache, { runs: [props.runs[0]] }, 1)).not.toBe(cache)
  })

  test("a changed drawing or colour is painted", () => {
    const drawn: { x: number; baseline: number }[] = [], colors: unknown[] = []
    const [size, setSize] = createSignal(20), [color, setColor] = createSignal<"text" | "accent">("text")
    const formula = createMemo((): InlineBox => {
      const width = size()
      return { measure: () => ({ width, ascent: 9, descent: 3 }), draw: (_canvas, x, baseline, value) => { drawn.push({ x, baseline }); colors.push(value) } }
    })
    const app = render(() => <Paragraph color={color()} selectable={false} runs={[{ text: "x " }, { text: "f", box: formula() }]} />)
    expect(drawn).toHaveLength(1)
    setColor("accent")
    app.flush()
    expect(drawn).toHaveLength(2)
    expect(colors[1]).not.toEqual(colors[0])
    setSize(80)
    app.flush()
    expect(drawn).toHaveLength(3)
    app.unmount()
  })
})
