import { Row, Text } from "@sunglint/ui"
import { Separator } from "@sunglint/components"

export default function SeparatorVertical() {
  return (
    <Row class="px-4 py-2.5 gap-3 items-center rounded-xl bg-surface border border-border">
      <Text text="Docs" class="text-sm font-medium text-text" />
      <Separator orientation="vertical" height={16} />
      <Text text="Components" class="text-sm font-medium text-text" />
      <Separator orientation="vertical" height={16} />
      <Text text="Themes" class="text-sm font-medium text-text" />
      <Separator orientation="vertical" height={16} />
      <Text text="Changelog" class="text-sm font-medium text-muted-text" />
    </Row>
  )
}
