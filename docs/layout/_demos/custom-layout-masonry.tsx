import { Col, For, Layout, Row, Text, createSignal, defineLayoutProtocol } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const CARDS = [
  { id: "c1", title: "SDF Shadows", body: "Analytical soft shadows rendered in one fragment pass." },
  { id: "c2", title: "Glyph Atlas", body: "Sub-pixel positioned text runs." },
  { id: "c3", title: "Custom Protocols", body: "Write measure + place once in TypeScript. No browser reflows or ResizeObserver loops." },
  { id: "c4", title: "Oklab Gradients", body: "Perceptually uniform multi-stop fills." },
  { id: "c5", title: "Out-paint Overlays", body: "Popovers and tooltips escape clipped frames automatically." },
  { id: "c6", title: "Setup-once TSX", body: "Signals patch individual scene properties directly." },
]

export default function CustomMasonryDemo() {
  const [cols, setCols] = createSignal(3)
  const [tallest, setTallest] = createSignal(0)

  const masonryLayout = defineLayoutProtocol<number>({
    measure(width, children) {
      const count = cols()
      const gap = 10
      const colWidth = Math.max(80, (width - gap * (count - 1)) / count)
      const heights = new Array<number>(count).fill(0)

      const placements = children.map(child => {
        // Pick the shortest column for each card
        let targetCol = 0
        for (let i = 1; i < count; i++) {
          if (heights[i] < heights[targetCol]) targetCol = i
        }
        const box = child.measure(colWidth)
        const x = targetCol * (colWidth + gap)
        const y = heights[targetCol]
        heights[targetCol] = y + box.height + gap
        return { box, x, y }
      })

      const totalHeight = Math.max(0, ...heights.map(h => (h > 0 ? h - gap : 0)))
      return {
        height: totalHeight,
        place(_, placeChild) {
          for (const item of placements) placeChild(item.box, { x: item.x, y: item.y })
          return totalHeight
        },
      }
    },
  })

  return (
    <Col class="gap-3">
      <Row class="items-center justify-between">
        <Row class="gap-1.5">
          {[2, 3].map(n => (
            <Button size="sm" variant={cols() === n ? "default" : "outline"} onPress={() => setCols(n)}>{`${n} Columns`}</Button>
          ))}
        </Row>
        <Row class="h-5 px-2 items-center rounded-full border border-control-border">
          <Text text={`Settled height: ${Math.round(tallest())}px`} class="text-xs font-medium leading-none text-text" />
        </Row>
      </Row>

      <Layout layout={masonryLayout} onLayout={setTallest}>
        <For each={CARDS} itemKey={c => c.id}>
          {card => (
            <Col class="p-3 gap-1 rounded-xl bg-surface border border-border">
              <Text text={card.title} class="text-xs font-semibold text-text" />
              <Text text={card.body} class="text-xs leading-relaxed text-muted-text" />
            </Col>
          )}
        </For>
      </Layout>
    </Col>
  )
}
