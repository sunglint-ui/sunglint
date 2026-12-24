import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Field, InputGroup, NumberInput } from "@sunglint/components"

export default function NumberInputStates() {
  const [sm, setSm] = createSignal<number | undefined>(12)
  const [md, setMd] = createSignal<number | undefined>(24)
  const [lg, setLg] = createSignal<number | undefined>(48)
  const [port, setPort] = createSignal<number | undefined>(80)

  const portInvalid = () => (port() ?? 0) < 1024

  return (
    <Col gap={12}>
      <Row gap={8} align="end">
        <Field label="Small" grow={1}>
          <NumberInput size="sm" value={sm()} onChange={setSm} />
        </Field>
        <Field label="Medium" grow={1}>
          <NumberInput size="md" value={md()} onChange={setMd} />
        </Field>
        <Field label="Large" grow={1}>
          <NumberInput size="lg" value={lg()} onChange={setLg} />
        </Field>
      </Row>
      <Field
        label="Local Port"
        error={portInvalid() ? "Choose an unprivileged port (>= 1024)." : undefined}
        description={portInvalid() ? undefined : "Valid local port."}
      >
        <NumberInput
          value={port()}
          clampOnBlur={false}
          invalid={portInvalid()}
          onChange={setPort}
        />
      </Field>
      <Row gap={12}>
        <Field label="Read-Only" grow={1}>
          <InputGroup>
            <NumberInput readOnly value={4096} />
            <Text text="MB" accessibility={false} class="text-xs text-muted-text" />
          </InputGroup>
        </Field>
        <Field label="Disabled" disabled grow={1}>
          <InputGroup>
            <NumberInput value={100} />
            <Text text="%" accessibility={false} class="text-xs text-disabled-text" />
          </InputGroup>
        </Field>
      </Row>
    </Col>
  )
}
