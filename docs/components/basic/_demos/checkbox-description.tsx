import { Col, Text, createSignal } from "@sunglint/ui"
import { Checkbox, Label } from "@sunglint/components"

export default function CheckboxDescription() {
  const [notifications, setNotifications] = createSignal(true)
  const [marketing, setMarketing] = createSignal(false)

  return (
    <Col class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Label text="Desktop notifications" class="items-start gap-2.5">
        <Checkbox checked={notifications()} onChange={setNotifications} />
        <Col class="gap-0.5 flex-1">
          <Text text="Desktop notifications" class="text-sm font-medium text-text" />
          <Text
            text="Receive alerts when builds finish or background tasks need attention."
            class="text-xs text-muted-text"
          />
        </Col>
      </Label>
      <Label text="Release digest" class="items-start gap-2.5">
        <Checkbox checked={marketing()} onChange={setMarketing} />
        <Col class="gap-0.5 flex-1">
          <Text text="Release digest" class="text-sm font-medium text-text" />
          <Text
            text="Monthly summary of new components, GPU optimizations, and breaking changes."
            class="text-xs text-muted-text"
          />
        </Col>
      </Label>
    </Col>
  )
}
