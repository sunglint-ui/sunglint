/** @jsxImportSource @sunglint/ui */
import { expect, test } from "bun:test"
import { LazyList, ScrollView, createSignal, type Child, type Point } from "@sunglint/ui"
import { createScene, quadRecordWords, FineTree, type HostNode, type ParagraphCache, type SceneOptions } from "@sunglint/ui/host"
import { darkTheme } from "@sunglint/tailwind"
import { NativeInput } from "../../native/src/platform/native-input"
import { LazyMarkdown, Markdown } from "../src/markdown/markdown"

const noop = () => {}
const unexpected = (): never => { throw new Error("Unused rendering service.") }
const widthOf = (text: string) => text.length * 10

function fixture() {
  const tree = new FineTree(noop, noop)
  const viewport = { width: 360, height: 440, scale: 1, visible: true, focused: true, dark: true }
  const copied: string[] = []
  const text: SceneOptions["text"] = {
    clearCache: noop,
    prepareText(_, props, revision) {
      const value = props.text
      const font = props.font ?? "14px sans-serif"
      const lines = value.split("\n")
      const idealWidth = Math.max(0, ...lines.map(widthOf))
      const cache = {
        text: value, font, revision, idealWidth,
        wrapped: undefined as { height: number; lines: { text: string }[] } | undefined,
        wrap(_width: number, lineHeight: number) {
          cache.wrapped = { height: lines.length * lineHeight, lines: lines.map(text => ({ text })) }
          return true
        },
      }
      return cache
    },
    wrapEditorText: unexpected, measureText: (_, value) => widthOf(value),
    prepareParagraph(_, props, revision) {
      const value = props.runs.map(run => run.text).join("")
      const font = props.font ?? "14px sans-serif"
      const lines = value.split("\n")
      const cache: ParagraphCache = {
        text: value, font, runs: props.runs, revision, whiteSpace: props.whiteSpace ?? "normal",
        direction: "ltr", idealWidth: Math.max(...lines.map(widthOf)),
        wrap(width, { lineHeight = 20 }) {
          let offset = 0
          cache.wrapped = {
            width, lineHeight, height: lines.length * lineHeight, maxLines: Infinity, overflow: "clip",
            lines: lines.map((text, index) => {
              const advance = widthOf(text)
              const start = offset
              const end = offset += text.length + Number(index < lines.length - 1)
              return {
                width: advance, y: index * lineHeight, height: lineHeight, baseline: (lineHeight + 10) / 2,
                direction: "ltr", left: 0, right: advance,
                fragments: [{ text, font, x: 0, advance, direction: "ltr", source: { run: 0, start, end } }],
              }
            }),
          }
          return true
        },
      }
      return cache
    },
  }
  let pending: ((time: number) => void) | undefined
  let time = 0
  let input!: NativeInput
  let solidQuads = 0
  const scene = createScene({
    viewTree: tree, text, viewport: () => viewport, theme: { get: () => darkTheme },
    requestFrame(callback) {
      pending = callback
      return () => { pending = undefined }
    },
    lineTextures: {
      emitText: noop, emitTextLine: noop,
      emitParagraph(target, line, _fragments, x) {
        target.beginLine()
        target.push(x, line.y, line.width, line.height, 0, 0, 1, 1, 0xffffffff, false, { id: 1, references: 0 })
        target.commitLine()
      },
      prune: noop, dispose: noop,
    },
    imageTextures: { image: unexpected, svg: () => ({ id: 1, references: 0 }), prune: noop, dispose: noop },
    presenter: {
      render({ batches, tables }) {
        let order: Uint32Array | undefined
        let instances: Uint32Array | undefined
        tables.order.flush((data, offset, length) => { order = new Uint32Array(data, offset, length / 4) }, true)
        tables.instances.flush((data, offset, length) => { instances = new Uint32Array(data, offset, length / 4) }, true)
        solidQuads = 0
        for (const { start, count } of batches) {
          for (let index = start; index < start + count; index++) {
            const kind = instances![(order![index] + 1) * quadRecordWords.instances - 1]
            if (kind === 0 || kind === 2) solidQuads++
          }
        }
        return { orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: batches.length }
      },
      dispose: noop,
    },
    connectInput(interaction, fail) {
      return input = new NativeInput({
        setWindowTextInput: noop, setWindowCursor: noop, openWindowURL: unexpected,
        writeWindowClipboard: value => { copied.push(value) },
      }, interaction, () => viewport, text, fail)
    },
    onError(error) { throw error },
  })
  function tick() {
    const callback = pending
    pending = undefined
    if (!callback) throw new Error("Expected a scheduled frame.")
    callback(time += 16)
  }
  function textBlocks(node = tree.root): HostNode[] {
    return node.spec.kind === "paragraph" ? [node] : node.layoutChildren.flatMap(textBlocks)
  }
  return {
    scene, copied, tick,
    get solidQuads() { return solidQuads },
    update(view: () => Child) { scene.update(view); tick() },
    visibleText() { return textBlocks().map(node => node.paragraphCache?.text) },
    point(block: number, x: number): Point {
      const { bounds } = textBlocks()[block]
      return { x: bounds.x + x, y: bounds.y + 10 }
    },
    send(type: "pointerdown" | "pointermove" | "pointerup", point: Point, shiftKey = false) {
      input.handle({ type, ...point, button: 0, shiftKey })
    },
    press(key: string, metaKey = false) {
      input.handle({ type: "keydown", key, metaKey, ctrlKey: false, altKey: false, shiftKey: false, repeat: false })
    },
    copy() { input.handle({ type: "textcommand", command: "copy" }) },
    settle() {
      for (let frames = 0; pending; frames++) {
        if (frames === 12) throw new Error("Selection did not settle.")
        tick()
      }
    },
  }
}

const fence = "```"

test.each([["Markdown", Markdown], ["LazyMarkdown", LazyMarkdown]] as const)("%s selects and copies prose and code in either drag direction", (_name, View) => {
  const app = fixture()
  const text = ["First **note**", "", fence + "ts", "\tlet n = 1", "  n += 2", fence, "", "Last paragraph."].join("\n")
  try {
    app.update(() => <View text={text} />)
    const unselected = app.solidQuads
    const start = app.point(0, 60)
    const end = app.point(2, 40)
    const expected = "note\n\n\tlet n = 1\n  n += 2\n\nLast"

    for (const [anchor, head] of [[start, end], [end, start]]) {
      app.send("pointerdown", anchor)
      app.send("pointermove", head)
      app.send("pointerup", head)
      app.settle()
      expect(app.solidQuads).toBeGreaterThanOrEqual(unselected + 4)
      app.copy()
      expect(app.copied.at(-1)).toBe(expected)
    }

    app.press("a", true)
    app.copy()
    expect(app.copied.at(-1)).toBe("First note\n\n\tlet n = 1\n  n += 2\n\nLast paragraph.")
    app.press("Escape")
    app.settle()
    app.copy()
    expect(app.copied).toHaveLength(3)
    expect(app.solidQuads).toBe(unselected)
  } finally {
    app.scene.dispose()
  }
})

test.each([["Markdown", Markdown], ["LazyMarkdown", LazyMarkdown]] as const)("%s preserves a streamed selection and clears it on a rewrite", (_name, View) => {
  const app = fixture()
  const partial = ["Before", "", fence + "ts", "  const count = 1"].join("\n")
  try {
    const [source, setSource] = createSignal(partial)
    app.update(() => <View text={source()} />)
    const start = app.point(0, 0)
    const end = app.point(1, 70)
    app.send("pointerdown", start)
    app.send("pointermove", end)
    app.send("pointerup", end)
    app.settle()
    app.copy()
    expect(app.copied).toEqual(["Before\n\n  const"])

    const completed = [partial, "  count++", fence, "", "More text."].join("\n")
    setSource(completed)
    app.settle()
    app.copy()
    expect(app.copied).toEqual(["Before\n\n  const", "Before\n\n  const"])

    setSource(completed.replace("Before", "Reworded"))
    app.settle()
    app.copy()
    expect(app.copied).toHaveLength(2)
  } finally {
    app.scene.dispose()
  }
})

test("dragging past a scroll edge continues selecting without more pointer movement", () => {
  const app = fixture()
  const [offset, setOffset] = createSignal(0)
  const text = Array.from({ length: 10 }, (_, index) => "Block " + index).join("\n\n")
  try {
    app.update(() => <ScrollView height={60} offset={offset()} onScroll={setOffset}><Markdown text={text} /></ScrollView>)
    const point = { x: 90, y: 100 }
    app.send("pointerdown", app.point(0, 0))
    app.send("pointermove", point)
    for (let frame = 0; frame < 8; frame++) app.tick()
    expect(offset()).toBeGreaterThan(60)
    app.send("pointerup", point)
    const released = offset()
    app.settle()
    expect(offset()).toBe(released)
    app.copy()
    expect(app.copied[0]).toStartWith("Block 0\n\nBlock 1\n\nBlock 2")
  } finally {
    app.scene.dispose()
  }
})

test("a LazyMarkdown drag and its copied range survive repeated window eviction", () => {
  const app = fixture()
  const [offset, setOffset] = createSignal(0)
  const blocks = Array.from({ length: 200 }, (_, index) => "Block " + index)
  try {
    app.update(() => <LazyMarkdown text={blocks.join("\n\n")} height={60} offset={offset()} onScroll={setOffset} overscan={0} />)
    app.send("pointerdown", app.point(0, 0))
    app.send("pointermove", { x: 100, y: 144 })
    for (let frame = 0; frame < 32; frame++) app.tick()
    expect(offset()).toBeGreaterThan(300)
    expect(app.visibleText().length).toBeLessThan(6)

    app.send("pointerup", { x: 100, y: 144 })
    app.settle()
    app.copy()
    const selection = app.copied[0].split("\n\n")
    expect(selection.length).toBeGreaterThan(10)
    expect(selection).toEqual(blocks.slice(0, selection.length))

    setOffset(6000)
    app.settle()
    expect(app.visibleText()).toContain(selection.at(-1)!)
    app.copy()
    expect(app.copied.at(-1)).toBe(selection.join("\n\n"))

    setOffset(0)
    app.settle()
    app.copy()
    expect(app.copied).toEqual(Array(3).fill(selection.join("\n\n")))
  } finally {
    app.scene.dispose()
  }
})

test("a focused Markdown selection can still be copied after its LazyList item scrolls offscreen", () => {
  const app = fixture()
  const [offset, setOffset] = createSignal(0)
  const items = Array.from({ length: 200 }, (_, id) => ({ id, text: id ? `Item ${id}` : "Before\n\nAfter." }))
  try {
    app.update(() => <LazyList items={items} itemKey={item => item.id} renderItem={item => <Markdown text={item.text} />}
      height={100} offset={offset()} onScroll={setOffset} estimatedItemHeight={24} />)
    const start = app.point(0, 0)
    const end = app.point(1, 50)
    app.send("pointerdown", start)
    app.send("pointermove", end)
    app.send("pointerup", end)
    app.settle()
    app.copy()

    setOffset(3400)
    app.settle()
    app.copy()
    expect(offset()).toBeGreaterThan(3000)
    expect(app.copied).toEqual(["Before\n\nAfter", "Before\n\nAfter"])
  } finally {
    app.scene.dispose()
  }
})

test("LazyMarkdown mounts a window of table rows and can scroll into a large table", () => {
  const app = fixture()
  const [offset, setOffset] = createSignal(0)
  const text = ["| Name | Value |", "| --- | --- |",
    ...Array.from({ length: 1000 }, (_, index) => `| Row ${index} | Value ${index} |`)].join("\n")
  try {
    app.update(() => <LazyMarkdown text={text} height={160} offset={offset()} onScroll={setOffset} overscan={0} />)
    expect(app.visibleText()).toContain("Row 0")
    expect(app.visibleText().length).toBeLessThan(24)
    setOffset(20000)
    app.settle()
    expect(app.visibleText()).not.toContain("Row 0")
    expect(app.visibleText().some(value => /^Row [1-9]\d{2}$/.test(value ?? ""))).toBe(true)
    expect(app.visibleText().length).toBeLessThan(24)
  } finally {
    app.scene.dispose()
  }
})
