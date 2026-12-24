import { Col, Row, createSignal } from "@sunglint/ui"
import { DatePicker, Field } from "@sunglint/components"

export default function DatePickerStates() {
  const [sm, setSm] = createSignal<string | undefined>("2026-12-05")
  const [md, setMd] = createSignal<string | undefined>("2026-12-12")
  const [lg, setLg] = createSignal<string | undefined>("2026-12-25")
  const [requiredDate, setRequiredDate] = createSignal<string | undefined>(undefined)

  return (
    <Col gap={12}>
      <Row gap={8} align="end">
        <Field label="Small" grow={1}>
          <DatePicker size="sm" value={sm()} onChange={setSm} />
        </Field>
        <Field label="Medium" grow={1}>
          <DatePicker size="md" value={md()} onChange={setMd} />
        </Field>
        <Field label="Large" grow={1}>
          <DatePicker size="lg" value={lg()} onChange={setLg} />
        </Field>
      </Row>
      <Field
        label="Renewal Date"
        required
        error={requiredDate() ? undefined : "Please select a renewal date."}
      >
        <DatePicker width={220} clearable value={requiredDate()} onChange={setRequiredDate} />
      </Field>
      <Field label="Disabled" disabled>
        <DatePicker width={220} value="2026-12-05" />
      </Field>
    </Col>
  )
}
