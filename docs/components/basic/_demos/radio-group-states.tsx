import { Col, Text, createSignal } from "@sunglint/ui"
import { Label, Radio, RadioGroup } from "@sunglint/components"

export default function RadioStates() {
  const [region, setRegion] = createSignal("")

  return (
    <Col gap={16}>
      <RadioGroup value="a" disabled>
        <Label text="Disabled selected" disabled>
          <Radio value="a" />
          <Text text="Disabled selected" class="text-sm text-disabled-text" />
        </Label>
        <Label text="Disabled unselected" disabled>
          <Radio value="b" />
          <Text text="Disabled unselected" class="text-sm text-disabled-text" />
        </Label>
      </RadioGroup>
      <RadioGroup value={region()} onChange={setRegion} invalid={region() === ""}>
        <Label text="US East" class="items-start gap-2.5">
          <Radio value="us" />
          <Col class="gap-0.5 flex-1">
            <Text text="US East" class="text-sm font-medium text-text" />
            <Text text="Low latency for North America." class="text-xs text-muted-text" />
          </Col>
        </Label>
        <Label text="EU Central" class="items-start gap-2.5">
          <Radio value="eu" />
          <Col class="gap-0.5 flex-1">
            <Text text="EU Central" class="text-sm font-medium text-text" />
            <Text text="GDPR compliant Frankfurt cluster." class="text-xs text-muted-text" />
          </Col>
        </Label>
        <Label text="Asia Pacific (Maintenance)" disabled>
          <Radio value="ap" disabled />
          <Text text="Asia Pacific (Maintenance)" class="text-sm text-disabled-text" />
        </Label>
      </RadioGroup>
    </Col>
  )
}
