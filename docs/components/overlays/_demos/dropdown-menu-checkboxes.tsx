import { Col, Row, Spacer, Text, createSignal } from "@sunglint/ui"
import {
  Button, DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent,
  DropdownMenuLabel, DropdownMenuTrigger,
} from "@sunglint/components"

export default function DropdownMenuCheckboxDemo() {
  const [showGrid, setShowGrid] = createSignal(true)
  const [snapGuides, setSnapGuides] = createSignal(true)
  const [wireframe, setWireframe] = createSignal(false)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between gap-4">
        <DropdownMenu>
          <DropdownMenuTrigger>
            <Button size="sm" variant="outline">View Options</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent width={220}>
            <DropdownMenuLabel>Canvas Overlays</DropdownMenuLabel>
            <DropdownMenuCheckboxItem checked={showGrid()} onChange={setShowGrid}>
              Pixel Grid<Spacer /><Text text="⌘'" accessibility={false} class="text-xs font-mono text-muted-text" />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={snapGuides()} onChange={setSnapGuides}>
              Snap Guides<Spacer /><Text text="⌘;" accessibility={false} class="text-xs font-mono text-muted-text" />
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={wireframe()} onChange={setWireframe}>
              Wireframe Mode
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Text
          text={`Grid: ${showGrid() ? "on" : "off"} · Guides: ${snapGuides() ? "on" : "off"} · Wireframe: ${wireframe() ? "on" : "off"}`}
          class="text-xs text-muted-text"
        />
      </Row>
    </Col>
  )
}
