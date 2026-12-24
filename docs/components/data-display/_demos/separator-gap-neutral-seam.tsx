import { Col, Row, Text } from "@sunglint/ui"
import { Separator } from "@sunglint/components"

export default function SeparatorSeamDemo() {
  return (
    <Col class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Col class="gap-0.5">
        <Text text="Zero-Footprint Seam Hairlines" class="text-sm font-semibold text-text" />
        <Text text="With seam={true}, the 1px divider centers inside the 16px parent gap instead of doubling it to 33px." class="text-xs text-muted-text" />
      </Col>

      <Separator seam />

      <Row class="items-center gap-4">
        <Text text="Overview" class="text-xs font-medium text-text" />
        <Separator orientation="vertical" seam inset={2} />
        <Text text="Deployments" class="text-xs font-medium text-text" />
        <Separator orientation="vertical" seam inset={2} />
        <Text text="Logs" class="text-xs font-medium text-muted-text" />
      </Row>
    </Col>
  )
}
