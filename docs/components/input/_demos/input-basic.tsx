import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Field, Input } from "@sunglint/components"

export default function InputBasic() {
  const [name, setName] = createSignal("sunglint-studio")
  const [submitted, setSubmitted] = createSignal("")

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field
        label="Workspace Name"
        description="Press Enter to submit. Supports CJK IME, Cmd/Ctrl+A, and Cmd/Ctrl+Z."
      >
        <Input
          placeholder="my-project"
          value={name()}
          onChange={setName}
          onSubmit={setSubmitted}
        />
      </Field>
      <Row class="items-center gap-1.5">
        <Text text="Last submitted:" class="text-xs text-muted-text" />
        <Text text={submitted() || "—"} class="text-xs font-mono text-text" />
      </Row>
    </Col>
  )
}
