import { Col, Row, createSignal } from "@sunglint/ui"
import { ColorPicker, Field } from "@sunglint/components"

export default function ColorPickerStates() {
  const [sm, setSm] = createSignal("#22c55e")
  const [md, setMd] = createSignal("#f97316")
  const [lg, setLg] = createSignal("#8b5cf6")

  return (
    <Col gap={12}>
      <Row gap={8} align="end">
        <Field label="Small">
          <ColorPicker size="sm" value={sm()} onChange={setSm} width={140} />
        </Field>
        <Field label="Medium">
          <ColorPicker size="md" value={md()} onChange={setMd} width={150} />
        </Field>
        <Field label="Large">
          <ColorPicker size="lg" value={lg()} onChange={setLg} width={160} />
        </Field>
      </Row>
      <Row gap={12}>
        <Field label="Contrast Warning" error="Too light for body copy.">
          <ColorPicker width={160} value="#e4e4e7" />
        </Field>
        <Field label="Disabled" disabled>
          <ColorPicker width={160} value="#3b82f6" />
        </Field>
      </Row>
    </Col>
  )
}
