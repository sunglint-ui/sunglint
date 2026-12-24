import { Col, Row, Text } from "@sunglint/ui"
import { Spinner } from "@sunglint/components"

export default function SpinnerDemo() {
  return (
    <Col class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Col class="gap-2">
        <Text text="Sizes (xs / sm / md / lg):" class="text-xs text-muted-text" />
        <Row class="items-center gap-4">
          <Spinner size="xs" />
          <Spinner size="sm" />
          <Spinner size="md" />
          <Spinner size="lg" />
        </Row>
      </Col>

      <Col class="gap-2">
        <Text text="With labels & variants:" class="text-xs text-muted-text" />
        <Row class="items-center gap-5">
          <Spinner size="sm" label="Syncing workspace…" />
          <Spinner size="sm" variant="muted" label="Indexing symbols…" />
        </Row>
      </Col>
    </Col>
  )
}
