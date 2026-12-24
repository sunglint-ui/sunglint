import { Col, For, Row, Text, createEffect, createSelector, createSignal, onCleanup } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const ITEMS = ["Alpha", "Beta", "Gamma", "Delta"] as const

export default function SelectorEffectDemo() {
  const [active, setActive] = createSignal<string>("Alpha")
  const [ticks, setTicks] = createSignal(0)
  const isSelected = createSelector(active)

  createEffect(() => {
    const current = active()
    const timer = setTimeout(() => setTicks(t => t + 1), 0)
    onCleanup(() => clearTimeout(timer))
    void current
  })

  return (
    <Col maxWidth={420} class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between">
        <Text text="O(1) list selection with createSelector" class="text-xs text-muted-text" />
        <Text text={`effect runs: ${ticks()}`} class="text-xs font-mono text-muted-text" />
      </Row>
      <Row class="gap-2 flex-wrap">
        <For each={ITEMS}>
          {item => (
            <Button size="sm" variant={isSelected(item) ? "default" : "outline"} onPress={() => setActive(item)}>{item}</Button>
          )}
        </For>
      </Row>
    </Col>
  )
}
