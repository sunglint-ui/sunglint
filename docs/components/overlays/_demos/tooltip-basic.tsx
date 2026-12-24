import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Tooltip } from "@sunglint/components"

const shortcutBadge = (keys: string) => (
  <Row class="px-1 py-0.5 rounded bg-surface/15">
    <Text text={keys} accessibility={false} class="text-xs font-mono leading-none text-surface" />
  </Row>
)

export default function TooltipBasicDemo() {
  const [lastAction, setLastAction] = createSignal("Hover or Tab onto a button")

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center gap-2">
        <Tooltip content={["Save workspace", shortcutBadge("⌘S")]} delayMs={150}>
          <Button size="sm" variant="outline" onPress={() => setLastAction("Saved workspace")}>Save</Button>
        </Tooltip>
        <Tooltip content={["Undo last edit", shortcutBadge("⌘Z")]} delayMs={150}>
          <Button size="sm" variant="outline" onPress={() => setLastAction("Undid last edit")}>Undo</Button>
        </Tooltip>
        <Tooltip content={["Open command palette", shortcutBadge("⌘K")]} delayMs={150}>
          <Button size="sm" variant="outline" onPress={() => setLastAction("Opened palette")}>Command</Button>
        </Tooltip>
      </Row>
      <Text text={lastAction()} class="text-xs text-muted-text" />
    </Col>
  )
}
