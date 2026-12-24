import {
  Col, For, Row, ScrollView, Text,
  createLayoutWindow, createScrollController, createSignal,
  defineLayoutProtocol, resolveViewportWindow,
} from "@sunglint/ui"
import { Button } from "@sunglint/components"

const TOTAL_ROWS = 5_000
const ROW_HEIGHT = 34
const OVERSCAN = ROW_HEIGHT * 4

export default function ViewportProtocolDemo() {
  const controller = createScrollController()
  const windowRef = createLayoutWindow()
  const [range, setRange] = createSignal({ start: 0, end: 12 })

  const visibleIndices = () => {
    const { start, end } = range()
    return Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i)
  }

  const virtualProtocol = defineLayoutProtocol({
    viewport: {
      prepare(viewport) {
        const req = viewport.request
        const target =
          req?.kind === "id" && typeof req.id === "string" && req.id.startsWith("row-")
            ? { x: 0, y: Number(req.id.slice(4)) * ROW_HEIGHT, width: viewport.width, height: ROW_HEIGHT }
            : undefined

        const resolved = resolveViewportWindow(viewport, {
          extent: { width: viewport.width, height: TOTAL_ROWS * ROW_HEIGHT },
          overscan: { x: 0, y: OVERSCAN },
          target,
        })

        const start = Math.max(0, Math.floor(resolved.coverage.y / ROW_HEIGHT))
        const end = Math.min(TOTAL_ROWS, Math.ceil((resolved.coverage.y + resolved.coverage.height) / ROW_HEIGHT))
        const prev = range()
        if (start !== prev.start || end !== prev.end) setRange({ start, end })
        return resolved
      },
    },
    measure(_width, children, _viewport, resolved) {
      const win = resolved!
      const covY = win.coverage.y
      const measured = children.map(child => ({
        index: typeof child.layoutData === "number" ? child.layoutData : 0,
        box: child.measure(win.extent.width),
      }))
      return {
        window: win,
        origin: { x: 0, y: covY },
        place(_, placeChild) {
          for (const item of measured) {
            placeChild(item.box, { x: 0, y: item.index * ROW_HEIGHT - covY, height: ROW_HEIGHT })
          }
        },
      }
    },
  })

  return (
    <Col class="gap-2.5">
      <Row class="items-center justify-between gap-2">
        <Row class="gap-1.5">
          <Button size="sm" variant="outline" onPress={() => controller.scrollTo("row-2500", { align: "center" })}>Jump #2,500</Button>
          <Button size="sm" variant="ghost" onPress={() => controller.scrollToStart()}>Top</Button>
        </Row>
        <Row class="h-5 px-2 items-center rounded-full bg-panel border border-border">
          <Text
            text={`Mounted: ${range().end - range().start} / ${TOTAL_ROWS.toLocaleString()} rows`}
            class="text-xs font-medium leading-none text-text"
          />
        </Row>
      </Row>

      <ScrollView
        height={190}
        controller={controller}
        windowRef={windowRef}
        layout={virtualProtocol}
        class="rounded-xl bg-surface border border-border"
      >
        <For each={visibleIndices()} itemKey={idx => idx}>
          {idx => (
            <Row
              id={`row-${idx}`}
              layoutData={idx}
              height={ROW_HEIGHT}
              class="px-3 items-center justify-between border-b border-border"
            >
              <Text text={`Virtual Row #${idx + 1}`} class="text-xs font-medium text-text" />
              <Text text={`y = ${(idx * ROW_HEIGHT).toLocaleString()}px`} class="text-xs font-mono tabular-nums text-muted-text" />
            </Row>
          )}
        </For>
      </ScrollView>
    </Col>
  )
}
