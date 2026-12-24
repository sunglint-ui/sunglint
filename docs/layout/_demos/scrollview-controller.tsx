import { Col, For, Row, ScrollView, Text, createScrollController } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const ITEMS = Array.from({ length: 24 }, (_, i) => ({
  id: `row-${i + 1}`,
  title: `Shader Pass #${i + 1}`,
  detail: i % 2 === 0 ? "Analytical SDF quad batch" : "Text atlas instanced draw",
}))

export default function ScrollViewControllerDemo() {
  const controller = createScrollController()
  const metrics = () => controller.metrics.get()

  return (
    <Col class="gap-3">
      <Row class="items-center justify-between gap-2">
        <Row class="gap-1.5">
          <Button size="sm" variant="outline" onPress={() => controller.scrollToStart()}>Top</Button>
          <Button size="sm" variant="outline" onPress={() => controller.scrollTo("row-12", { align: "center" })}>Jump #12</Button>
          <Button size="sm" variant="outline" onPress={() => controller.scrollToEnd()}>Bottom</Button>
        </Row>
        <Text
          text={`${Math.round(metrics().offset)} / ${Math.round(metrics().maxOffset)} px`}
          class="text-xs font-mono tabular-nums text-muted-text"
        />
      </Row>

      <ScrollView
        controller={controller}
        height={180}
        class="p-2 gap-1.5 rounded-xl bg-surface border border-border"
      >
        <For each={ITEMS} itemKey={item => item.id}>
          {item => (
            <Row
              id={item.id}
              class="px-3 py-2 items-center justify-between rounded-lg bg-panel"
            >
              <Text text={item.title} class="text-sm font-medium text-text" />
              <Text text={item.detail} class="text-xs text-muted-text" />
            </Row>
          )}
        </For>
      </ScrollView>
    </Col>
  )
}
