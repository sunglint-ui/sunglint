import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Progress } from "@sunglint/components"

export default function ProgressInteractive() {
  const [value, setValue] = createSignal(45)

  return (
    <Col class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Col class="gap-1.5">
        <Row class="items-center justify-between">
          <Text text="Asset bundle upload" class="text-sm font-medium text-text" />
          <Text text={`${value()}%`} class="text-xs text-muted-text" />
        </Row>
        <Progress
          ariaLabel="Asset bundle upload"
          value={value()}
          variant={value() >= 100 ? "success" : "default"}
        />
      </Col>
      <Row gap={8}>
        <Button size="sm" variant="outline" onPress={() => setValue(v => Math.max(0, v - 20))}>-20%</Button>
        <Button size="sm" variant="outline" onPress={() => setValue(v => Math.min(100, v + 20))}>+20%</Button>
        <Button size="sm" variant="secondary" onPress={() => setValue(100)}>Complete</Button>
        <Button size="sm" variant="ghost" onPress={() => setValue(0)}>Reset</Button>
      </Row>
    </Col>
  )
}
