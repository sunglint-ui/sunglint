import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Field, Input } from "@sunglint/components"

export function App() {
  const [name, setName] = createSignal("World")
  const [count, setCount] = createSignal(0)

  return (
    <Col width="100%" height="100%" class="p-6 items-center justify-center bg-background">
      <Col maxWidth={380} width="100%" class="p-5 gap-3 rounded-xl bg-surface border border-border">
        <Text text={`Hello, ${name()}!`} class="text-lg font-semibold text-text" />
        <Field label="Your Name">
          <Input value={name()} onChange={setName} />
        </Field>
        <Row class="items-center gap-2">
          <Button onPress={() => setCount(n => n + 1)}>{`Clicked ${count()} times`}</Button>
          <Button variant="outline" onPress={() => setCount(0)}>Reset</Button>
        </Row>
      </Col>
    </Col>
  )
}
