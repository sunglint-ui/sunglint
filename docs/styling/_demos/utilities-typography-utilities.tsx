import { Col, Row, Text } from "@sunglint/ui"

export default function TypographyDemo() {
  return (
    <Col class="p-4 gap-2 rounded-xl bg-surface border border-border">
      <Text text="Section Heading" class="text-lg font-bold tracking-tight text-text" />
      <Row class="items-center gap-3">
        <Text text="$49.00" class="text-sm font-mono tabular-nums line-through text-muted-text" />
        <Text text="$29.00" class="text-sm font-mono font-semibold tabular-nums text-accent" />
        <Text text="Limited offer" class="text-xs italic uppercase tracking-wider text-success" />
      </Row>
      <Text
        text="Truncated single-line preview that cleanly elides when space runs out inside narrow containers."
        class="text-xs text-muted-text truncate"
      />
    </Col>
  )
}
