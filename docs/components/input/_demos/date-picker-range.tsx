import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { DatePicker, Field, type DateRange } from "@sunglint/components"

export default function DatePickerRange() {
  const [range, setRange] = createSignal<DateRange | undefined>({
    start: "2026-12-05",
    end: "2026-12-12",
  })

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field
        label="Billing Period"
        description='mode="range" supports two-click selection with live hover range preview.'
      >
        <DatePicker
          mode="range"
          width={260}
          clearable
          value={range()}
          onChange={setRange}
        />
      </Field>
      <Row class="items-center gap-1.5">
        <Text text="Selected range:" class="text-xs text-muted-text" />
        <Text
          text={range()?.start ? `${range()!.start} → ${range()!.end ?? "…"}` : "—"}
          class="text-xs font-mono tabular-nums text-text"
        />
      </Row>
    </Col>
  )
}
