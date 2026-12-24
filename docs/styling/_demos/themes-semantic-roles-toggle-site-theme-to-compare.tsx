import { Col, Row, Text } from "@sunglint/ui"

export default function ThemeRolesDemo() {
  return (
    <Row class="gap-2">
      <Col class="flex-1 p-3 rounded-lg items-center justify-center bg-background border border-border">
        <Text text="bg-background" class="text-xs font-mono text-text" />
      </Col>
      <Col class="flex-1 p-3 rounded-lg items-center justify-center bg-surface border border-border">
        <Text text="bg-surface" class="text-xs font-mono text-text" />
      </Col>
      <Col class="flex-1 p-3 rounded-lg items-center justify-center bg-panel border border-border">
        <Text text="bg-panel" class="text-xs font-mono text-text" />
      </Col>
      <Col class="flex-1 p-3 rounded-lg items-center justify-center bg-accent">
        <Text text="bg-accent" class="text-xs font-mono text-white" />
      </Col>
    </Row>
  )
}
