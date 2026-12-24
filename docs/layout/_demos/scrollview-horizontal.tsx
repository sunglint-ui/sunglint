import { Col, For, Row, ScrollView, Text, createScrollController } from "@sunglint/ui"

const TAGS = [
  "WebGPU", "Metal", "Direct3D 12", "WebGL 2", "Analytical SDF",
  "Setup-once TSX", "Tailwind v4", "Overlay Out-paint", "Virtual Lists", "Typeahead",
]

export default function ScrollViewHorizontal() {
  const controller = createScrollController()
  const h = () => controller.horizontalMetrics.get()

  return (
    <Col class="gap-2">
      <Row class="items-center justify-between">
        <Text text="Scroll horizontally (trackpad or Shift+wheel)" class="text-xs text-muted-text" />
        <Text
          text={`${Math.round(h().offset)} / ${Math.round(h().maxOffset)} px`}
          class="text-xs font-mono tabular-nums text-muted-text"
        />
      </Row>
      <ScrollView
        axis="horizontal"
        controller={controller}
        class="p-2 rounded-xl bg-surface border border-border"
      >
        <Row class="gap-2">
          <For each={TAGS}>
            {tag => (
              <Row class="px-3 py-1.5 rounded-full bg-panel border border-border">
                <Text text={tag} class="text-xs font-medium text-text" />
              </Row>
            )}
          </For>
        </Row>
      </ScrollView>
    </Col>
  )
}
