import { Col, createSignal } from "@sunglint/ui"
import { Field, Textarea } from "@sunglint/components"

export default function TextareaStates() {
  const [reason, setReason] = createSignal("Too short")
  const invalid = () => reason().trim().length < 16

  return (
    <Col gap={12}>
      <Field
        label="Rejection Reason"
        hint={`${reason().length} chars`}
        error={invalid() ? "Enter at least 16 characters." : undefined}
        description={invalid() ? undefined : "Ready to submit."}
      >
        <Textarea
          rows={2}
          value={reason()}
          invalid={invalid()}
          onChange={setReason}
        />
      </Field>
      <Field label="Read-Only License Header">
        <Textarea
          rows={2}
          readOnly
          value={"MIT License\nCopyright (c) Sunglint"}
        />
      </Field>
      <Field label="Disabled" disabled>
        <Textarea rows={2} value="Editing is disabled." />
      </Field>
    </Col>
  )
}
