import { Col, Text, createSignal } from "@sunglint/ui"
import { Checkbox, Label } from "@sunglint/components"

export default function CheckboxStates() {
  const [agreed, setAgreed] = createSignal(false)

  return (
    <Col gap={12}>
      <Label text="Disabled unchecked" disabled>
        <Checkbox checked={false} disabled />
        <Text text="Disabled unchecked" class="text-sm text-disabled-text" />
      </Label>
      <Label text="Disabled checked" disabled>
        <Checkbox checked={true} disabled />
        <Text text="Disabled checked" class="text-sm text-disabled-text" />
      </Label>
      <Label text="Confirm license agreement" class="items-start gap-2.5">
        <Checkbox checked={agreed()} invalid={!agreed()} onChange={setAgreed} />
        <Col class="gap-0.5 flex-1">
          <Text text="Confirm license agreement" class="text-sm font-medium text-text" />
          <Text text="Required before publishing your release." class="text-xs text-muted-text" />
        </Col>
      </Label>
    </Col>
  )
}
