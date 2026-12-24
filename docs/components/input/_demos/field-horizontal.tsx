import { Col, Text, createSignal } from "@sunglint/ui"
import { Field, Input, InputGroup, Label, NumberInput, Switch } from "@sunglint/components"

export default function FieldHorizontal() {
  const [host, setHost] = createSignal("api.sunglint.dev")
  const [timeoutMs, setTimeoutMs] = createSignal<number | undefined>(5000)
  const [retries, setRetries] = createSignal(true)

  return (
    <Col class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Field label="Endpoint" required orientation="horizontal" labelWidth={120}>
        <Input value={host()} onChange={setHost} />
      </Field>
      <Field
        label="Timeout"
        description="Aborts stalled requests."
        orientation="horizontal"
        labelWidth={120}
      >
        <InputGroup width={160}>
          <NumberInput value={timeoutMs()} min={500} max={60000} step={500} onChange={setTimeoutMs} />
          <Text text="ms" accessibility={false} class="text-xs text-muted-text" />
        </InputGroup>
      </Field>
      <Field label="Auto-Retry" orientation="horizontal" labelWidth={120}>
        <Label text="Retry idempotent requests" class="gap-2.5">
          <Switch checked={retries()} onChange={setRetries} />
          <Text text="Retry idempotent requests" accessibility={false} class="text-sm font-medium text-text" />
        </Label>
      </Field>
    </Col>
  )
}
