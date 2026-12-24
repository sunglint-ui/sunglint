import { Col, createSignal } from "@sunglint/ui"
import { Field, Textarea } from "@sunglint/components"

export default function TextareaAutoResize() {
  const [message, setMessage] = createSignal("Line 1: Type or press Enter to expand smoothly…\nLine 2: Press Enter again to watch it grow up to 6 rows.")

  return (
    <Col minHeight={236} class="p-4 rounded-xl bg-surface border border-border">
      <Field
        label="Prompt"
        hint={`${message().length} chars`}
        description="Grows from 2 rows up to 6 rows automatically, then reveals a GPU scrollbar."
      >
        <Textarea
          rows={2}
          maxRows={6}
          autoResize
          value={message()}
          onChange={setMessage}
        />
      </Field>
    </Col>
  )
}
