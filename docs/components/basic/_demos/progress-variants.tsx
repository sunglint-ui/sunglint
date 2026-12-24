import { Col, Row, Text } from "@sunglint/ui"
import { Progress } from "@sunglint/components"

export default function ProgressVariants() {
  return (
    <Col class="p-4 gap-3.5 rounded-xl bg-surface border border-border">
      <Col class="gap-1.5">
        <Row class="items-center justify-between">
          <Text text="Small (4 px)" class="text-sm font-medium text-text" />
          <Text text="55%" class="text-xs text-muted-text" />
        </Row>
        <Progress ariaLabel="Small" size="sm" value={55} />
      </Col>
      <Col class="gap-1.5">
        <Row class="items-center justify-between">
          <Text text="Default (8 px)" class="text-sm font-medium text-text" />
          <Text text="100%" class="text-xs text-muted-text" />
        </Row>
        <Progress ariaLabel="Default" size="md" variant="success" value={100} />
      </Col>
      <Col class="gap-1.5">
        <Row class="items-center justify-between">
          <Text text="Warning quota" class="text-sm font-medium text-text" />
          <Text text="78%" class="text-xs text-muted-text" />
        </Row>
        <Progress ariaLabel="Warning quota" size="md" variant="warning" value={78} />
      </Col>
      <Col class="gap-1.5">
        <Row class="items-center justify-between">
          <Text text="Large danger (12 px)" class="text-sm font-medium text-text" />
          <Text text="92%" class="text-xs text-muted-text" />
        </Row>
        <Progress ariaLabel="Large danger" size="lg" variant="danger" value={92} />
      </Col>
      <Progress ariaLabel="Custom track" value={64} class="h-3.5 rounded-md bg-panel" />
    </Col>
  )
}
