import { Col, Row, createSignal } from "@sunglint/ui"
import { Field, Select, type SelectOption } from "@sunglint/components"

const ROLES: SelectOption[] = [
  { value: "owner", label: "Owner" },
  { value: "editor", label: "Editor" },
  { value: "viewer", label: "Viewer" },
]

export default function SelectStates() {
  const [compact, setCompact] = createSignal<string>("editor")
  const [required, setRequired] = createSignal<string | undefined>(undefined)

  return (
    <Col gap={12}>
      <Row gap={12} align="end">
        <Field label="Compact (sm)">
          <Select size="sm" width={160} options={ROLES} value={compact()} onChange={setCompact} />
        </Field>
        <Field label="Disabled" disabled>
          <Select width={160} options={ROLES} value="owner" />
        </Field>
      </Row>
      <Field
        label="Workspace role"
        required
        error={required() === undefined ? "Please select a role." : undefined}
      >
        <Select
          placeholder="Select a role (required)…"
          width={240}
          options={ROLES}
          value={required()}
          onChange={setRequired}
        />
      </Field>
    </Col>
  )
}
