import { Col, Collapse, For, Row, Text, createSignal, spring } from "@sunglint/ui"
import { Button } from "@sunglint/components"

interface Item {
  readonly id: number
  readonly label: string
}

export default function EnterExitDemo() {
  let nextId = 3
  const [items, setItems] = createSignal<readonly Item[]>([
    { id: 1, label: "WebGPU SDF Pass" },
    { id: 2, label: "Glyph Atlas Batch" },
  ])
  const [detailsOpen, setDetailsOpen] = createSignal(true)

  const addItem = () => {
    const id = nextId++
    setItems(prev => [...prev, { id, label: `Render Task #${id}` }])
  }

  return (
    <Col class="gap-3">
      <Row class="items-center gap-2">
        <Button size="sm" onPress={addItem}>Add Item</Button>
        <Button size="sm" variant="outline" onPress={() => setDetailsOpen(v => !v)}>{detailsOpen() ? "Collapse Details" : "Expand Details"}</Button>
      </Row>

      <Collapse expanded={detailsOpen()} animation={{ durationMs: 220, easing: "ease-out" }}>
        <Row class="p-3 rounded-xl bg-panel border border-border">
          <Text
            text="Collapse animates height smoothly on the GPU without rewrapping inner text."
            class="text-xs text-muted-text"
          />
        </Row>
      </Collapse>

      <Col class="gap-1.5">
        <For each={items()} itemKey={item => item.id}>
          {item => (
            <Row
              transition={{
                enter: { opacity: 0, translateY: -8, scale: 0.96, heightFactor: 0 },
                exit: { opacity: 0, translateX: 24, heightFactor: 0 },
                enterAnimation: spring({ responseMs: 280, dampingRatio: 0.85 }),
                exitAnimation: { durationMs: 180, easing: "ease-in-out" },
              }}
              class="px-3 py-2 items-center justify-between rounded-lg bg-surface border border-border"
            >
              <Row class="items-center gap-2">
                <Row class="h-5 px-2 items-center rounded-full bg-panel border border-border">
                  <Text text={`#${item.id}`} class="text-xs font-medium font-mono leading-none text-text" />
                </Row>
                <Text text={item.label} class="text-sm text-text" />
              </Row>
              <Button size="sm" variant="ghost" onPress={() => setItems(prev => prev.filter(x => x.id !== item.id))}>Remove</Button>
            </Row>
          )}
        </For>
      </Col>
    </Col>
  )
}
