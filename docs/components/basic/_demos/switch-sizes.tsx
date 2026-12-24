import { Col, Text, createSignal } from "@sunglint/ui"
import { Label, Switch } from "@sunglint/components"

export default function SwitchSizes() {
  const [compact, setCompact] = createSignal(true)
  const [regular, setRegular] = createSignal(true)

  return (
    <Col gap={14}>
      <Label text="Compact toolbar density (sm)">
        <Switch size="sm" checked={compact()} onChange={setCompact} />
        <Text text="Compact toolbar density (sm)" class="text-sm text-text" />
      </Label>
      <Label text="Reduced motion override (md)" class="items-start gap-2.5">
        <Switch size="md" checked={regular()} onChange={setRegular} />
        <Col class="gap-0.5 flex-1">
          <Text text="Reduced motion override (md)" class="text-sm font-medium text-text" />
          <Text
            text="Respect system accessibility settings while keeping focus cues crisp."
            class="text-xs text-muted-text"
          />
        </Col>
      </Label>
    </Col>
  )
}
