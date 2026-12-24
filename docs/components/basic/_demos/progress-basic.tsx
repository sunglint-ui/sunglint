import { Col, Row, Text } from "@sunglint/ui"
import { Progress } from "@sunglint/components"

export default function ProgressBasic() {
  return (
    <Col class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Col class="gap-1.5">
        <Row class="items-center justify-between">
          <Text text="Compiling shaders" class="text-sm font-medium text-text" />
          <Text text="68%" class="text-xs text-muted-text" />
        </Row>
        <Progress ariaLabel="Compiling shaders" value={68} />
      </Col>
      <Progress ariaLabel="Storage used" value={34} />
    </Col>
  )
}
