import { Text, createSignal } from "@sunglint/ui"
import { Label, Radio, RadioGroup } from "@sunglint/components"

export default function RadioBasic() {
  const [density, setDensity] = createSignal("comfortable")

  return (
    <RadioGroup value={density()} onChange={setDensity}>
      <Label text="Default">
        <Radio value="default" />
        <Text text="Default" class="text-sm text-text" />
      </Label>
      <Label text="Comfortable">
        <Radio value="comfortable" />
        <Text text="Comfortable" class="text-sm text-text" />
      </Label>
      <Label text="Compact">
        <Radio value="compact" />
        <Text text="Compact" class="text-sm text-text" />
      </Label>
    </RadioGroup>
  )
}
