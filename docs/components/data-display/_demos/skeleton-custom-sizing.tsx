import { Col, Row } from "@sunglint/ui"
import { Skeleton } from "@sunglint/components"

export default function SkeletonCustomDemo() {
  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center gap-3">
        <Skeleton circle class="size-10 bg-accent/20" />
        <Col grow={1} class="gap-2">
          <Skeleton class="h-3.5 w-36 rounded-md bg-panel border border-border" />
          <Skeleton class="h-3 w-24 rounded-md" />
        </Col>
      </Row>
      <Skeleton class="h-8 rounded-lg bg-panel border border-border" />
    </Col>
  )
}
