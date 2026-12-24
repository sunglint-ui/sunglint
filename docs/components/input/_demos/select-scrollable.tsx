import { Col, createSignal } from "@sunglint/ui"
import { Field, Select, type SelectOption } from "@sunglint/components"

const TIMEZONES: SelectOption[] = [
  { value: "utc", label: "UTC — Coordinated Universal Time" },
  { value: "est", label: "America/New_York (EST)" },
  { value: "cst", label: "America/Chicago (CST)" },
  { value: "mst", label: "America/Denver (MST)" },
  { value: "pst", label: "America/Los_Angeles (PST)" },
  { value: "lon", label: "Europe/London (GMT)" },
  { value: "ber", label: "Europe/Berlin (CET)" },
  { value: "par", label: "Europe/Paris (CET)" },
  { value: "dxb", label: "Asia/Dubai (GST)" },
  { value: "blr", label: "Asia/Kolkata (IST)" },
  { value: "sin", label: "Asia/Singapore (SGT)" },
  { value: "sha", label: "Asia/Shanghai (CST)" },
  { value: "tyo", label: "Asia/Tokyo (JST)" },
  { value: "sel", label: "Asia/Seoul (KST)" },
  { value: "syd", label: "Australia/Sydney (AEST)" },
  { value: "akl", label: "Pacific/Auckland (NZST)" },
]

export default function SelectScrollable() {
  const [tz, setTz] = createSignal<string>("sha")

  return (
    <Col class="p-4 rounded-xl bg-surface border border-border">
      <Field label="Timezone">
        <Select
          width={280}
          maxHeight={200}
          options={TIMEZONES}
          value={tz()}
          onChange={setTz}
        />
      </Field>
    </Col>
  )
}
