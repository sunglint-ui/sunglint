import { Col, Text } from "@sunglint/ui"
import { Progress } from "@sunglint/components"

export default function ProgressIndeterminate() {
  return (
    <Col class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Col class="gap-1.5">
        <Text text="Connecting to GPU worker…" class="text-sm font-medium text-text" />
        <Progress ariaLabel="Connecting to GPU worker" />
      </Col>
      <Progress ariaLabel="Syncing" size="sm" variant="success" />
    </Col>
  )
}
