import { Col, createSignal } from "@sunglint/ui"
import { Field, Input } from "@sunglint/components"

export default function InputStates() {
  const [email, setEmail] = createSignal("invalid-email")
  const isInvalid = () => !email().includes("@")

  return (
    <Col gap={12}>
      <Field
        label="Email Address"
        error={isInvalid() ? "Please enter a valid email containing @." : undefined}
        description={isInvalid() ? undefined : "Looks good!"}
      >
        <Input
          type="email"
          value={email()}
          invalid={isInvalid()}
          onChange={setEmail}
        />
      </Field>
      <Field label="Read-Only Endpoint">
        <Input readOnly value="https://api.sunglint.dev/v1" />
      </Field>
      <Field label="Disabled Field" disabled>
        <Input value="Unavailable" />
      </Field>
    </Col>
  )
}
