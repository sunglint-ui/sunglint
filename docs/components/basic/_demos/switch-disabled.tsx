import { Col, Text } from "@sunglint/ui"
import { Label, Switch } from "@sunglint/components"

export default function SwitchDisabled() {
  return (
    <Col gap={12}>
      <Label text="Disabled off" disabled>
        <Switch checked={false} disabled />
        <Text text="Disabled off" class="text-sm text-disabled-text" />
      </Label>
      <Label text="Disabled on" disabled>
        <Switch checked={true} disabled />
        <Text text="Disabled on" class="text-sm text-disabled-text" />
      </Label>
    </Col>
  )
}
