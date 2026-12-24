import { Col, Text } from "@sunglint/ui"
import { Separator } from "@sunglint/components"

export default function SeparatorHorizontal() {
  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Col class="gap-0.5">
        <Text text="Sunglint Primitives" class="text-sm font-semibold text-text" />
        <Text text="GPU-rendered desktop and web UI with Setup-once TSX." class="text-xs text-muted-text" />
      </Col>
      <Separator />
      <Text text="Styled with @sunglint/tailwind semantic roles." class="text-xs text-muted-text" />
    </Col>
  )
}
