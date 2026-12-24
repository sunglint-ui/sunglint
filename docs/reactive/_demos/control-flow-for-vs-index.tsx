import { Col, For, Index, Row, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

interface RowItem {
  readonly id: string
  readonly name: string
}

export default function ListsDemo() {
  const [rows, setRows] = createSignal<readonly RowItem[]>([
    { id: "a", name: "WebGPU" },
    { id: "b", name: "Metal" },
    { id: "c", name: "Direct3D 12" },
  ])

  const rotate = () => setRows(prev => [...prev.slice(1), prev[0]])

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between">
        <Text text="Reorder keeps keyed node identity in <For>:" class="text-xs text-muted-text" />
        <Button size="sm" variant="outline" onPress={rotate}>Rotate</Button>
      </Row>

      <Row class="gap-3">
        <Col grow={1} class="p-2.5 gap-1.5 rounded-lg bg-panel border border-border">
          <Text text="<For> (keyed by id)" class="text-xs font-semibold text-text" />
          <For each={rows()} itemKey={r => r.id}>
            {(item, index) => (
              <Row class="px-2.5 py-1.5 justify-between rounded bg-surface border border-border">
                <Text text={item.name} class="text-xs text-text" />
                <Text text={`#${index()}`} class="text-xs font-mono text-muted-text" />
              </Row>
            )}
          </For>
        </Col>

        <Col grow={1} class="p-2.5 gap-1.5 rounded-lg bg-panel border border-border">
          <Text text="<Index> (keyed by slot)" class="text-xs font-semibold text-text" />
          <Index each={rows()}>
            {(item, index) => (
              <Row class="px-2.5 py-1.5 justify-between rounded bg-surface border border-border">
                <Text text={item().name} class="text-xs text-text" />
                <Text text={`slot ${index}`} class="text-xs font-mono text-muted-text" />
              </Row>
            )}
          </Index>
        </Col>
      </Row>
    </Col>
  )
}
