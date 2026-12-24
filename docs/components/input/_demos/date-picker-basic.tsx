import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { DatePicker, Field } from "@sunglint/components"

export default function DatePickerBasic() {
  const [date, setDate] = createSignal<string | undefined>("2026-12-05")

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field
        label="Release Date"
        description="Click the trigger or press Enter/Space to open the calendar; use arrows, PageUp/Down, and Enter."
      >
        <DatePicker
          width={220}
          clearable
          value={date()}
          onChange={setDate}
        />
      </Field>
      <Row class="items-center gap-1.5">
        <Text text="ISO value:" class="text-xs text-muted-text" />
        <Text text={date() ?? "—"} class="text-xs font-mono tabular-nums text-text" />
      </Row>
    </Col>
  )
}
