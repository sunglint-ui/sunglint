import { Col, Row, Text } from "@sunglint/ui"
import { Kbd } from "@sunglint/components"

export default function KbdDemo() {
  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between">
        <Text text="Command Palette" class="text-sm text-text" />
        <Kbd keys={["⌘", "K"]} />
      </Row>
      <Row class="items-center justify-between">
        <Text text="Quick Switch Workspace" class="text-sm text-text" />
        <Kbd keys={["⌘", "⇧", "P"]} separator="+" />
      </Row>
      <Row class="items-center justify-between">
        <Text text="Compact hint (sm)" class="text-sm text-text" />
        <Kbd size="sm" keys="Esc" />
      </Row>
    </Col>
  )
}
