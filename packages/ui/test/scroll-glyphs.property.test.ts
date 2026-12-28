import { mark, recordText, type Marker } from "./glyph-fixture"
import { expect, test } from "bun:test"
import { createScene, type SceneInput } from "../src/runtime/scene"
import type { HostNode } from "../src/runtime/tree-nodes"
import type { RenderFrame, ScenePresenter } from "../src/render/presenter"
import type { ImageTextures, LineTextures } from "../src/render/resources"
import { quadRecordWords } from "../src/host"
import { SceneFocus } from "../src/input/focus"
import { headlessText } from "../../testing/src/text"
import { createDefaultSharedSceneBackend } from "../src/runtime/scene-wasm"
import {
  batch, Col, createScrollController, createSignal, defineLayoutProtocol, Layout, LazyList, Paragraph, rawColor, Rect, Row,
  ScrollView, signal, Text, type Child,
} from "../src/index"
import { random } from "./harness"
import { testDark, testLight } from "./themes"

const width = 320, height = 200

/** Places its children below each other, as a user's own layout does. */
const stack = defineLayoutProtocol({
  measure(available, children) {
    const measured = children.map(child => child.measure(available))
    return {
      height: measured.reduce((sum, child) => sum + child.height, 0),
      place(_, place) {
        let y = 0
        for (const child of measured) { place(child, { x: 0, y }); y += child.height }
      },
    }
  },
})

const island = (...children: Child[]) => Layout({ layout: stack, children })

/** Mounts a view and reads the text that the draw tables put on the screen. */
function mountText(build: () => HostNode, theme = signal(testDark)) {
  const markers = new Map<string, Marker>(), names = new Map<number, string>()
  const marker = (name: string, w: number, h: number): Marker => {
    let found = markers.get(name)
    if (!found) {
      markers.set(name, found = { id: 500 + markers.size, x: 0, width: w, height: h, uv: [0, 0, 1, 1], references: 1 })
      names.set(found.id, name)
    }
    return found
  }
  const lineTextures: LineTextures = {
    ...recordText((text, _font, color, lineHeight) => marker(`${text}@${color}`, Math.max(8, text.length * 7), lineHeight)),
    emitParagraph(target, line, fragments, x) {
      mark(target, marker(fragments.map(f => `${f.text}@${f.color}`).join("+"), Math.max(8, Math.round(line.width)), 12), x, line.y)
    },
    flush() {}, prune() {}, dispose() {},
  }
  const unused = (): never => { throw new Error("unused") }
  const imageTextures: ImageTextures = { image: unused, svg: unused, flush() {}, prune() {}, dispose() {} }
  let frame!: RenderFrame
  const tables = [0, 1, 2, 3].map(() => new Uint8Array(0))
  const presenter: ScenePresenter = {
    partialRedraw: true,
    render(next) {
      frame = next
      for (const [i, table] of [next.tables.order, next.tables.instances, next.tables.rects, next.tables.anchors].entries()) {
        const full = tables[i].byteLength !== table.byteLength
        if (full) tables[i] = new Uint8Array(table.byteLength)
        table.flush((data, offset, length) => { tables[i].set(new Uint8Array(data, offset, length), offset) }, full)
      }
      return { orderWrites: 0, instanceWrites: 0, rectWrites: 0, anchorWrites: 0, textureUploads: 0, drawCalls: next.batches.length }
    },
    dispose() {},
  }
  const backend = createDefaultSharedSceneBackend()
  let pending: ((now: number) => void) | undefined, now = 0
  const scene = createScene({
    sharedBackend: backend, presenter, theme, text: headlessText, lineTextures, imageTextures,
    viewport: () => ({ width, height, scale: 1 }),
    requestFrame: callback => { pending = callback; return () => { if (pending === callback) pending = undefined } },
    connectInput: (interaction): SceneInput => ({
      focus: new SceneFocus({ isFocused: () => true, focus() {}, blur() {}, wrapTab: true }, interaction),
      pointer: { reconcile() {}, dispose() {} }, viewHost: unused, openLink() {},
    }),
    onError: error => { throw error },
  })
  const settle = () => {
    for (let i = 0; pending && i < 30; i++) { const callback = pending; pending = undefined; callback(now += 16) }
    expect(pending).toBeUndefined()
  }
  scene.update(build)
  settle()
  return {
    settle,
    /** Every line on the screen with its position, in reading order. */
    visible(): string[] {
      const [order, instanceWords, placementWords] = tables.map(t => new Uint32Array(t.buffer))
      const [, instances, placements, anchors] = tables.map(t => new Float32Array(t.buffer))
      const lines: { text: string; x: number; y: number }[] = []
      for (const batch of frame.batches) {
        const text = batch.texture === undefined ? undefined : names.get(batch.texture)
        if (text === undefined) continue
        for (let q = batch.start; q < batch.start + batch.count; q++) {
          const quad = order[q] * quadRecordWords.instances
          const placement = instanceWords[quad + 10] * quadRecordWords.rects
          const anchor = placementWords[placement + 6] * quadRecordWords.anchors
          const x = instances[quad] + placements[placement] + anchors[anchor + 4]
          const y = instances[quad + 1] + placements[placement + 1] + anchors[anchor + 5]
          const top = anchors[anchor + 7] + anchors[anchor + 5]
          if (y + instances[quad + 3] <= Math.max(0, top) || y >= Math.min(height, top + anchors[anchor + 9])) continue
          lines.push({ text, x: Math.round(x), y: Math.round(y) })
        }
      }
      return lines.sort((a, b) => a.y - b.y || a.x - b.x || (a.text < b.text ? -1 : 1)).map(l => `${l.text} ${l.x},${l.y}`)
    },
    /** Prepares and paints all text again, whatever the last frames decided. */
    repaint() { scene.invalidateText(); settle() },
    dispose() { scene.dispose(); backend.dispose() },
  }
}

const words = (lines: string[]) => lines.map(line => line.slice(0, line.indexOf("@")))

test("a chat that follows its end shows every message in view when one arrives", () => {
  const [count, setCount] = createSignal(8)
  const app = mountText(() => ScrollView({
    width, height: 100, anchor: "end",
    children: () => Array.from({ length: count() }, (_, i) => island(Text({ text: `message ${i}` }))),
  }))
  try {
    expect(words(app.visible())).toEqual([3, 4, 5, 6, 7].map(i => `message ${i}`))
    setCount(12)
    app.settle()
    expect(words(app.visible())).toEqual([7, 8, 9, 10, 11].map(i => `message ${i}`))
  } finally { app.dispose() }
})

test("text in a custom layout appears when shorter content moves it into view", () => {
  const controller = createScrollController(), [filler, setFiller] = createSignal(600)
  const app = mountText(() => ScrollView({
    width, height: 100, controller,
    children: Col({ width, children: [island(Text({ text: "inside" })), Text({ text: "plain" }), Rect({ get height() { return filler() } })] }),
  }))
  try {
    controller.scrollToOffset({ y: 500 })
    app.settle()
    expect(app.visible()).toEqual([])
    setFiller(60)
    app.settle()
    expect(words(app.visible())).toEqual(["inside", "plain"])
  } finally { app.dispose() }
})

test("after any mix of scrolling, layout and paint changes the screen shows what a full repaint shows", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const next = random(seed), int = (n: number) => Math.floor(next() * n)
    const theme = signal(testDark), outer = createScrollController(), list = createScrollController()
    const texts = Array.from({ length: 12 }, (_, i) => createSignal(`text ${i}`))
    const heights = Array.from({ length: 4 }, () => createSignal(20))
    const colors = Array.from({ length: 3 }, () => createSignal(rawColor("#ff0000ff")))
    const [rows, setRows] = createSignal(12)
    let leaves = 0
    const leaf = (): Child => {
      const i = leaves++ % 12, text = texts[i][0], color = colors[i % 3][0]
      switch (int(6)) {
        case 0: return Paragraph({ selectable: false, get runs() { return [{ text: `${text()} `, color: "mutedText" as const }, { text: `link ${i}`, href: "https://sunglint.dev" }] } })
        case 1: return Paragraph({ selectable: false, get runs() { return [{ text: text(), color: color() }] } })
        case 2: return Rect({ get height() { return heights[i % 4][0]() } })
        case 3: return Text({ get text() { return text() }, color: "mutedText" })
        case 4: return Row({ padding: 3, gap: 2, children: [Text({ get text() { return text() }, grow: 1 }), Text({ text: `side ${i}` })] })
        default: return Text({ get text() { return text() }, get color() { return color() } })
      }
    }
    const node = (depth: number): Child => {
      const children = () => Array.from({ length: 2 + int(4) }, () => node(depth + 1))
      switch (int(depth > 2 ? 2 : 6)) {
        case 0: case 1: return leaf()
        case 2: return Col({ gap: int(3), children: children() })
        case 3: return island(...children())
        case 4: return depth ? ScrollView({ height: 60 + int(60), children: Col({ children: children() }) }) : leaf()
        default: return Row({ children: children() })
      }
    }
    const app = mountText(() => Col({ width, height, children: [
      ScrollView({ width, height: 110, controller: outer, anchor: next() < 0.3 ? "end" : "start",
        children: Col({ width, children: Array.from({ length: 6 }, () => node(0)) }) }),
      LazyList({ width, height: 90, controller: list, get items() { return Array.from({ length: rows() }, (_, i) => i) }, itemKey: i => i,
        estimatedItemHeight: 20, renderItem: i => island(Text({ text: `row ${i}`, get color() { return colors[i % 3][0]() } })) }),
    ] }), theme)
    try {
      for (let step = 0; step < 14; step++) {
        batch(() => {
          for (let changes = 1 + int(3); changes > 0; changes--) switch (int(7)) {
            case 0: texts[int(12)][1]("word ".repeat(1 + int(20)) + step); break
            case 1: heights[int(4)][1](5 + int(70)); break
            case 2: outer.scrollToOffset({ y: int(500) }); break
            case 3: list.scrollToOffset({ y: int(400) }); break
            case 4: theme.set(next() < 0.5 ? testLight : testDark); break
            case 5: colors[int(3)][1](rawColor(["#00ff00ff", "#0000ffff", "#123456ff"][int(3)])); break
            default: setRows(4 + int(20))
          }
        })
        app.settle()
        const shown = app.visible()
        app.repaint()
        expect(shown, `seed ${seed}, step ${step}`).toEqual(app.visible())
      }
    } finally { app.dispose() }
  }
})
