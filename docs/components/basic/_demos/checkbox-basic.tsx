import { Col, Text, createSignal } from "@sunglint/ui"
import { Checkbox, Label } from "@sunglint/components"

export default function CheckboxBasic() {
  const [terms, setTerms] = createSignal(true)
  const [updates, setUpdates] = createSignal(false)

  return (
    <Col gap={12}>
      <Label text="Accept terms and conditions">
        <Checkbox checked={terms()} onChange={setTerms} />
        <Text text="Accept terms and conditions" class="text-sm text-text" />
      </Label>
      <Label text="Subscribe to product updates">
        <Checkbox checked={updates()} onChange={setUpdates} />
        <Text text="Subscribe to product updates" class="text-sm text-text" />
      </Label>
    </Col>
  )
}
