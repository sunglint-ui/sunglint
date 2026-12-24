import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Checkbox, Field, FieldSet, Input, Label, NumberInput, Switch } from "@sunglint/components"

export default function FieldSetDemo() {
  const [locked, setLocked] = createSignal(false)
  const [org, setOrg] = createSignal("Sunglint Labs")
  const [seats, setSeats] = createSignal<number | undefined>(12)
  const [sso, setSso] = createSignal(true)

  return (
    <Col class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between pb-3 border-b border-border">
        <Label text="Lock billing section" class="items-start gap-2.5">
          <Col class="pt-0.5">
            <Switch checked={locked()} onChange={setLocked} />
          </Col>
          <Col class="gap-0.5">
            <Text text="Lock billing section" accessibility={false} class="text-sm font-medium text-text" />
            <Text text="Cascades disabled state through FieldSet to every nested control." accessibility={false} class="text-xs text-muted-text" />
          </Col>
        </Label>
      </Row>
      <FieldSet
        legend="Billing Profile"
        description="Shared across invoices and seat provisioning."
        disabled={locked()}
      >
        <Field label="Organization" required>
          <Input value={org()} onChange={setOrg} />
        </Field>
        <Field label="Licensed Seats">
          <NumberInput stepper="split" width={140} value={seats()} min={1} max={500} onChange={setSeats} />
        </Field>
        <Field label="Security">
          <Label text="Enforce SAML SSO" disabled={locked()} class="gap-2.5">
            <Checkbox checked={sso()} onChange={setSso} />
            <Text text="Enforce SAML SSO" accessibility={false} class="text-sm font-medium text-text" />
          </Label>
        </Field>
      </FieldSet>
    </Col>
  )
}
