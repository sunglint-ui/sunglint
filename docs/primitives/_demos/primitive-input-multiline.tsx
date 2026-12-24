import { Col, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"

export default function PrimitiveInputMultilineDemo() {
  const [notes, setNotes] = createSignal("Line one\nLine two")

  return (
    <Col class="p-3 gap-2 rounded-xl bg-surface border border-border">
      <Primitive.Input
        multiline
        height={72}
        paddingX={4}
        paddingY={4}
        placeholder="Write unstyled multiline text..."
        value={notes()}
        onChange={setNotes}
      />
      <Text text={`${notes().length} chars`} class="text-xs font-mono text-muted-text" />
    </Col>
  )
}
