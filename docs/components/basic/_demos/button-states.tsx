import { Col, Row, Show, createSignal } from "@sunglint/ui"
import { Button, Spinner } from "@sunglint/components"

export default function ButtonStates() {
  const [saving, setSaving] = createSignal(false)

  return (
    <Col gap={12}>
      <Row gap={8} align="center">
        <Button disabled>Disabled</Button>
        <Button variant="outline" disabled>Disabled Outline</Button>
        <Button disabled><Spinner size="xs" variant="onAccent" />Saving</Button>
      </Row>
      <Row gap={8} align="center">
        <Button disabled={saving()} onPress={() => setSaving(true)}>
          <Show when={saving()}><Spinner size="xs" variant="onAccent" /></Show>
          {saving() ? "Deploying" : "Deploy Release"}
        </Button>
        <Button variant="outline" disabled={!saving()} onPress={() => setSaving(false)}>Reset</Button>
      </Row>
    </Col>
  )
}
