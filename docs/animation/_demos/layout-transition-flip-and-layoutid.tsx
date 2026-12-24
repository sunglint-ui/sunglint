import { Col, For, Layers, Rect, Row, Show, Text, createSignal, spring } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "gpu", label: "GPU Pipeline" },
  { id: "shaders", label: "Custom Shaders" },
] as const

interface QueueRow {
  readonly id: string
  readonly title: string
  readonly tag: string
}

export default function FlipLayoutDemo() {
  const [activeTab, setActiveTab] = createSignal<(typeof TABS)[number]["id"]>("overview")
  const [rows, setRows] = createSignal<readonly QueueRow[]>([
    { id: "sdf", title: "SDF Rounded Rects", tag: "Pass 1" },
    { id: "atlas", title: "Glyph Atlas Upload", tag: "Pass 2" },
    { id: "flip", title: "GPU Anchor FLIP", tag: "Pass 3" },
  ])

  const rotateRows = () => setRows(prev => [prev[prev.length - 1], ...prev.slice(0, -1)])
  const reverseRows = () => setRows(prev => [...prev].reverse())

  return (
    <Col class="gap-3.5">
      <Row class="p-1 gap-1 rounded-xl bg-surface border border-border self-start">
        {TABS.map(tab => {
          const selected = () => activeTab() === tab.id
          return (
            <Layers
              cursor="pointer"
              onClick={() => setActiveTab(tab.id)}
              class="rounded-lg"
            >
              <Show when={selected()}>
                <Rect
                  layoutId="demo-tab-pill"
                  layoutTransition={spring({ responseMs: 280, dampingRatio: 0.78 })}
                  class="w-full h-full rounded-lg bg-accent"
                />
              </Show>
              <Row class="px-3 py-1.5 items-center justify-center">
                <Text
                  text={tab.label}
                  class="text-xs font-semibold"
                  color={selected() ? "onAccent" : "mutedText"}
                />
              </Row>
            </Layers>
          )
        })}
      </Row>

      <Row class="items-center gap-2">
        <Button size="sm" onPress={rotateRows}>Rotate List</Button>
        <Button size="sm" variant="outline" onPress={reverseRows}>Reverse Order</Button>
      </Row>

      <Col class="gap-1.5">
        <For each={rows()} itemKey={row => row.id}>
          {row => (
            <Row
              layoutTransition={spring({ responseMs: 300, dampingRatio: 0.82 })}
              class="px-3 py-2 items-center justify-between rounded-lg bg-surface border border-border"
            >
              <Text text={row.title} class="text-sm text-text" />
              <Row class="h-5 px-2 items-center rounded-full bg-panel border border-border">
                <Text text={row.tag} class="text-xs font-medium leading-none text-text" />
              </Row>
            </Row>
          )}
        </For>
      </Col>
    </Col>
  )
}
