import { Col, Row, Spacer, Text, createSignal } from "@sunglint/ui"
import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@sunglint/components"

export default function DropdownMenuBasicDemo() {
  const [lastAction, setLastAction] = createSignal("None yet")

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-4">
        <DropdownMenu>
          <DropdownMenuTrigger>
            <Button size="sm" variant="outline">File Actions</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent width={220}>
            <DropdownMenuLabel>Document</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => setLastAction("New Tab")}>
              New Tab<Spacer /><Text text="⌘T" accessibility={false} class="text-xs font-mono text-muted-text" />
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setLastAction("Duplicate")}>
              Duplicate<Spacer /><Text text="⌘D" accessibility={false} class="text-xs font-mono text-muted-text" />
            </DropdownMenuItem>
            <DropdownMenuItem disabled onSelect={() => setLastAction("Export PDF")}>Export PDF</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setLastAction("Share Link")}>
              Share Link<Spacer /><Text text="⇧⌘S" accessibility={false} class="text-xs font-mono text-muted-text" />
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive onSelect={() => setLastAction("Delete File")}>
              Delete File<Spacer /><Text text="⌫" accessibility={false} class="text-xs font-mono text-muted-text" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Text text={`Last action: ${lastAction()}`} class="text-xs text-muted-text" />
      </Row>
    </Col>
  )
}
