import { expect, test } from "bun:test"
import * as ui from "@sunglint/ui"
import * as runtime from "@sunglint/ui/compiler-runtime"
import { FineTree, createComponent } from "@sunglint/ui/host"
import { random } from "../../ui/test/harness"
import { variantGrid } from "./variant-grid"
import * as tw from "../src/runtime"

test("compiled hosts only read their variant again on a boundary or mode change", async () => {
  const view = await variantGrid(ui, runtime, tw)
  const items = Array.from({ length: 4096 }, (_, i) => i)
  const tree = new FineTree()
  const theme = ui.signal<ui.Theme>({ ...ui.fallbackTheme, mode: "light" })
  const check = (count: number, fill: string) => {
    const cells = tree.root.layoutChildren[0].layoutChildren
    expect(view.takeReads()).toBe(count)
    expect(cells.length).toBe(items.length)
    expect(cells.every(({ spec }) => spec.kind === "rect" && spec.props.style?.fill === fill)).toBe(true)
  }
  try {
    tree.setViewportWidth(800)
    tree.mount(() => createComponent(view.component, { items }), theme)
    check(4096, "text")
    tree.setViewportWidth(801)
    theme.set({ ...theme.get(), colors: { ...theme.get().colors, text: "#fefaef" } })
    check(0, "text")
    tree.setViewportWidth(639)
    check(4096, "accent")
    tree.setViewportWidth(640)
    check(4096, "text")
    theme.set({ ...theme.get(), mode: "dark" })
    check(4096, "border")
    theme.set({ ...theme.get(), mode: "light" })
    check(4096, "text")
  } finally { tree.dispose() }
})

test("environment dependencies follow the tested prefix and the active provider under batched changes", () => {
  const next = random(1849)
  const sets = [[], [640], [640, 768, 1024], [640, 640, 760], [768, 640, 1024], [480, 640, 900]]
  const branches = sets.flatMap(widths => [false, true].map(dark => ({ widths, dark, value: -1, count: 0 })))
  const sources = [ui.signal<ui.Theme>(ui.fallbackTheme), ui.signal<ui.Theme>(ui.fallbackTheme)]
  const active = ui.signal(sources[0])
  const tree = new FineTree()
  let exact = -1
  try {
    tree.mount(() => ui.ThemeContext.Provider({
      get value() { return active.get() },
      get children() {
        ui.createRenderEffect(() => { exact = runtime.readViewportWidth() })
        for (const item of branches) ui.createRenderEffect(() => {
          item.value = tw.readTwVariant([...item.widths], item.dark)
          item.count++
        })
        return undefined
      },
    }))
    for (let step = 0; step < 256; step++) {
      const before = branches.map(({ count, value }) => ({ count, value }))
      const width = [0, 479, 480, 639, 640, 641, 768, 800, 801, 900, 1024][Math.floor(next() * 11)]
      ui.batch(() => {
        tree.setViewportWidth(640)
        tree.setViewportWidth(width)
        sources[Number(next() < 0.5)].set({ ...ui.fallbackTheme, mode: next() < 0.5 ? "dark" : "light" })
        active.set(sources[Number(next() < 0.5)])
      })
      expect(exact).toBe(width)
      for (const [index, item] of branches.entries()) {
        const cut = item.widths.findIndex(threshold => threshold > width)
        const offset = item.dark && active.get().get().mode === "dark" ? item.widths.length + 1 : 0
        const expected = (cut === -1 ? item.widths.length : cut) + offset
        expect(item.value).toBe(expected)
        expect(item.count).toBe(before[index].count + Number(before[index].value !== expected))
      }
    }
  } finally { tree.dispose() }
})
