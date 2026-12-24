import { Col, Row, Text } from "@sunglint/ui"

export default function VisualsDemo() {
  return (
    <Row class="gap-3 items-stretch">
      <Col class="flex-1 p-4 gap-1.5 rounded-xl bg-linear-to-br from-blue-500 via-indigo-500 to-purple-600 shadow-lg">
        <Text text="Oklab Gradient" class="text-sm font-semibold text-white" />
        <Text text="Smooth multi-stop interpolation" class="text-xs text-white/80" />
      </Col>
      <Col class="flex-1 p-4 gap-1.5 rounded-xl bg-surface border border-border shadow-inner ring-2 ring-accent/40 ring-offset-2">
        <Text text="Inset Shadow + Ring" class="text-sm font-semibold text-text" />
        <Text text="Rendered without shifting layout" class="text-xs text-muted-text" />
      </Col>
    </Row>
  )
}
