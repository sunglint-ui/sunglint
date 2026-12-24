import { Col, createSignal } from "@sunglint/ui"
import { DatePicker, Field, parseIsoDate } from "@sunglint/components"

function isWeekend(iso: string): boolean {
  const p = parseIsoDate(iso)
  if (!p) return false
  const dow = new Date(Date.UTC(p.year, p.month, p.day)).getUTCDay()
  return dow === 0 || dow === 6
}

export default function DatePickerConstraints() {
  const [shipDate, setShipDate] = createSignal<string | undefined>("2026-12-09")

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field
        label="Business Shipping Date"
        description="Week starts on Monday, bounded to Dec 2–24, 2026, with weekends disabled."
      >
        <DatePicker
          width={220}
          weekStartsOn={1}
          min="2026-12-02"
          max="2026-12-24"
          isDateDisabled={isWeekend}
          value={shipDate()}
          onChange={setShipDate}
        />
      </Field>
    </Col>
  )
}
