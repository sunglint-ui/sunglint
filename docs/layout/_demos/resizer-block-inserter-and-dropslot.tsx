import {
  Col, DragOverlay, DropSlot, For, Rect, Row, Seam, Show, Text,
  createDragDrop, createSignal,
} from "@sunglint/ui"
import { Button } from "@sunglint/components"

interface BlockItem {
  readonly id: string
  readonly title: string
  readonly tag: string
}

export default function SeamBlockInserterDemo() {
  const dnd = createDragDrop<string>()
  let nextId = 4
  const [blocks, setBlocks] = createSignal<readonly BlockItem[]>([
    { id: "b1", title: "1. Architecture Overview", tag: "Heading" },
    { id: "b2", title: "2. Zero-Footprint Seam Protocol", tag: "Section" },
    { id: "b3", title: "3. GPU Insertion Indicators", tag: "Notes" },
  ])

  const insertAt = (index: number) => {
    const num = nextId++
    setBlocks(prev => {
      const next = [...prev]
      next.splice(index, 0, { id: `b${num}`, title: `${num}. New Block`, tag: "Inserted" })
      return next
    })
  }

  const moveTo = (id: string, targetIndex: number) => {
    setBlocks(prev => {
      const from = prev.findIndex(item => item.id === id)
      if (from < 0) return prev
      const item = prev[from]
      const next = prev.filter(entry => entry.id !== id)
      const adjusted = from < targetIndex ? targetIndex - 1 : targetIndex
      next.splice(Math.max(0, Math.min(next.length, adjusted)), 0, item)
      return next
    })
  }

  return (
    <Col class="gap-2.5">
      <Row class="items-center justify-between gap-2">
        <Text
          text="Hover the gap between blocks to insert (+), or drag any block onto a seam to reorder."
          class="text-xs text-muted-text"
        />
        <Row class="h-5 px-2 items-center rounded-full border border-control-border">
          <Text text={`${blocks().length} blocks`} class="text-xs font-medium leading-none text-text" />
        </Row>
      </Row>

      <Col class="p-3 gap-2.5 rounded-xl bg-surface border border-border">
        <DropSlot controller={dnd} accepts="block" onDrop={e => moveTo(e.data, 0)} />
        <For each={blocks()} itemKey={item => item.id}>
          {(item, index) => {
            const drag = dnd.draggable({
              type: "block",
              data: item.id,
              preview: () => (
                <Row width={240} class="px-3 py-2 items-center justify-between rounded-lg bg-panel border border-accent shadow-lg">
                  <Text text={item.title} class="text-xs font-medium text-text" />
                  <Row class="h-5 px-2 items-center rounded-full bg-surface border border-border">
                    <Text text={item.tag} class="text-xs font-medium leading-none text-muted-text" />
                  </Row>
                </Row>
              ),
            })

            return (
              <>
                <Row
                  {...drag.props}
                  class={drag.isDragging()
                    ? "px-3 py-2.5 items-center justify-between rounded-lg bg-panel border border-border opacity-40"
                    : "px-3 py-2.5 items-center justify-between rounded-lg bg-panel border border-border"}
                >
                  <Text text={item.title} class="text-xs font-medium text-text" />
                  <Row class="h-5 px-2 items-center rounded-full border border-control-border">
                    <Text text={item.tag} class="text-xs font-medium leading-none text-muted-text" />
                  </Row>
                </Row>

                <DropSlot controller={dnd} accepts="block" onDrop={e => moveTo(e.data, index() + 1)} />

                <Seam axis="vertical" hitSize={14} length={160}>
                  {({ hovered }) => (
                    <Show when={hovered.get() && !dnd.active()}>
                      <Row grow={1} align="center" gap={6}>
                        <Rect grow={1} height={1} class="bg-accent" />
                        <Button size="sm" variant="secondary" onPress={() => insertAt(index() + 1)}>+ Insert</Button>
                        <Rect grow={1} height={1} class="bg-accent" />
                      </Row>
                    </Show>
                  )}
                </Seam>
              </>
            )
          }}
        </For>
        <DragOverlay controller={dnd} />
      </Col>
    </Col>
  )
}
