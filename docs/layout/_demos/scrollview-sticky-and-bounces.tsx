import { Col, Row, ScrollView, Text, createScrollController } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const SECTIONS = [
  {
    id: "sec-render",
    title: "Render Passes",
    badge: "GPU",
    rows: ["SDF Quad Batch", "Glyph Atlas Upload", "Vector Tessellation", "Backdrop Blur"],
  },
  {
    id: "sec-layout",
    title: "Layout Primitives",
    badge: "Flow",
    rows: ["Row / Col Stacks", "Flow Wrapping", "Grid Tracks", "Zero-Footprint Resizer"],
  },
  {
    id: "sec-input",
    title: "Input & Motion",
    badge: "120fps",
    rows: ["interact Subscriptions", "FLIP layoutTransition", "Shared layoutId", "Elastic Overscroll"],
  },
] as const

export default function StickyBounceDemo() {
  const controller = createScrollController()
  const metrics = () => controller.metrics.get()

  return (
    <Col class="gap-2.5">
      <Row class="items-center justify-between gap-2">
        <Row class="gap-1.5">
          <Button size="sm" variant="outline" onPress={() => controller.scrollToStart()}>Top</Button>
          <Button size="sm" variant="outline" onPress={() => controller.scrollTo("sec-layout", { align: "start" })}>Layout</Button>
          <Button size="sm" variant="outline" onPress={() => controller.scrollTo("sec-input", { align: "start" })}>Motion</Button>
        </Row>
        <Text
          text={`offset ${Math.round(metrics().offset)} px · bounces`}
          class="text-xs font-mono tabular-nums text-muted-text"
        />
      </Row>

      <ScrollView
        controller={controller}
        bounces
        height={210}
        class="rounded-xl bg-surface border border-border"
      >
        {SECTIONS.map(section => (
          <Col id={section.id}>
            <Row
              class="sticky top-0 px-3 py-2 items-center justify-between bg-panel border-b border-border"
            >
              <Text text={section.title} class="text-xs font-semibold text-text" />
              <Row class="h-5 px-2 items-center rounded-full bg-surface border border-border">
                <Text text={section.badge} class="text-xs font-medium leading-none text-muted-text" />
              </Row>
            </Row>
            <Col class="p-2 gap-1.5">
              {section.rows.map(item => (
                <Row class="px-3 py-2 rounded-lg bg-surface border border-border">
                  <Text text={item} class="text-sm text-text" />
                </Row>
              ))}
            </Col>
          </Col>
        ))}
      </ScrollView>
    </Col>
  )
}
