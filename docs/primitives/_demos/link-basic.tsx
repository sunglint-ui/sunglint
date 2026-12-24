import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"

export default function LinkDemo() {
  const [visits, setVisits] = createSignal(0)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center gap-4">
        <Primitive.Link
          as={Row}
          ariaLabel="Open Sunglint Reference"
          href="https://sunglint-ui.github.io/sunglint/"
          class="py-0.5"
        >
          <Text text="Open Sunglint Reference" accessibility={false} class="text-sm font-medium text-accent underline" />
        </Primitive.Link>
        <Primitive.Link
          as={Text}
          text={`Internal Route (${visits()})`}
          onPress={() => setVisits(n => n + 1)}
          class="text-sm font-medium text-text underline"
        />
      </Row>
      <Text text={`Internal link activations: ${visits()}`} class="text-xs font-mono text-muted-text" />
    </Col>
  )
}
