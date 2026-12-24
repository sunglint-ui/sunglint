import { Col, Row, Spacer, Text, createSignal } from "@sunglint/ui"
import {
  ContextMenu, ContextMenuCheckboxItem, ContextMenuContent, ContextMenuItem,
  ContextMenuLabel, ContextMenuSeparator, ContextMenuTrigger,
} from "@sunglint/components"

export default function ContextMenuBasicDemo() {
  const [lastAction, setLastAction] = createSignal("Right-click anywhere inside the box")
  const [showRulers, setShowRulers] = createSignal(true)
  const [lockGuides, setLockGuides] = createSignal(false)

  return (
    <Col class="gap-2.5">
      <ContextMenu>
        <ContextMenuTrigger>
          <Col height={150} class="items-center justify-center gap-1 rounded-xl bg-panel border border-border">
            <Text text="Right-click here" class="text-sm font-medium text-text" />
            <Text text="Menu opens at the cursor and flips cleanly near viewport edges." class="text-xs text-muted-text" />
          </Col>
        </ContextMenuTrigger>
        <ContextMenuContent width={220}>
          <ContextMenuLabel>Canvas</ContextMenuLabel>
          <ContextMenuItem onSelect={() => setLastAction("Inspect Element")}>
            Inspect Element<Spacer /><Text text="⌥⌘I" accessibility={false} class="text-xs font-mono text-muted-text" />
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => setLastAction("Copy Frame as PNG")}>
            Copy Frame as PNG<Spacer /><Text text="⇧⌘C" accessibility={false} class="text-xs font-mono text-muted-text" />
          </ContextMenuItem>
          <ContextMenuItem disabled>Paste Here</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuCheckboxItem checked={showRulers()} onChange={setShowRulers}>
            Show Rulers<Spacer /><Text text="⇧R" accessibility={false} class="text-xs font-mono text-muted-text" />
          </ContextMenuCheckboxItem>
          <ContextMenuCheckboxItem checked={lockGuides()} onChange={setLockGuides}>
            Lock Guides
          </ContextMenuCheckboxItem>
          <ContextMenuSeparator />
          <ContextMenuItem destructive onSelect={() => setLastAction("Delete Selection")}>
            Delete Selection<Spacer /><Text text="⌫" accessibility={false} class="text-xs font-mono text-muted-text" />
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <Row class="items-center justify-between">
        <Text text={`Last action: ${lastAction()}`} class="text-xs text-muted-text" />
        <Text
          text={`Rulers: ${showRulers() ? "on" : "off"} · Guides: ${lockGuides() ? "locked" : "unlocked"}`}
          class="text-xs font-mono text-muted-text"
        />
      </Row>
    </Col>
  )
}
