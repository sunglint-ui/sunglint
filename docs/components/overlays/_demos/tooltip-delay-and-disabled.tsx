import { Col, Row, Text } from "@sunglint/ui"
import { Button, Tooltip } from "@sunglint/components"

export default function TooltipDelayDemo() {
  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Text text="Compare instant, default (300ms), delayed (500ms), and disabled tooltips:" class="text-xs text-muted-text" />
      <Row class="items-center gap-2">
        <Tooltip content="Instant tooltip (0ms)" delayMs={0}>
          <Button size="sm" variant="outline">Instant</Button>
        </Tooltip>
        <Tooltip content="Default delay (300ms)">
          <Button size="sm" variant="outline">Default</Button>
        </Tooltip>
        <Tooltip content="Slow delay (500ms)" delayMs={500}>
          <Button size="sm" variant="outline">Slow</Button>
        </Tooltip>
        <Tooltip content="Never shown" disabled>
          <Button size="sm" variant="ghost">Disabled Tip</Button>
        </Tooltip>
      </Row>
    </Col>
  )
}
