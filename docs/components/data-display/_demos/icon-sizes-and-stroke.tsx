import { Col, Row, Text } from "@sunglint/ui"
import { Icon } from "@sunglint/components"
import { Layers } from "lucide"

export default function IconSizesDemo() {
  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center gap-4">
        <Icon icon={Layers} size="xs" />
        <Icon icon={Layers} size="sm" />
        <Icon icon={Layers} size="md" />
        <Icon icon={Layers} size="lg" />
        <Icon icon={Layers} size="xl" />
        <Icon icon={Layers} size={28} absoluteStrokeWidth strokeWidth={1.75} class="text-accent" />
      </Row>
      <Text text="xs (12px) · sm (14px) · md (16px) · lg (20px) · xl (24px) · 28px absoluteStrokeWidth" class="text-xs text-muted-text" />
    </Col>
  )
}
