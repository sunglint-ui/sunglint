import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function ButtonInteractive() {
  const [count, setCount] = createSignal(0)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Text class="text-base font-semibold text-text">Count: {count()}</Text>
      <Row gap={8} align="center">
        <Button onPress={() => setCount(n => n + 1)}>Increment</Button>
        <Button variant="secondary" onPress={() => setCount(n => n + 5)}>+5</Button>
        <Button variant="destructive" disabled={count() === 0} onPress={() => setCount(0)}>Reset</Button>
      </Row>
    </Col>
  )
}
