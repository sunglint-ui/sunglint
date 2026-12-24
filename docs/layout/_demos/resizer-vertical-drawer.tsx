import { Col, Resizer, Row, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function ResizerVerticalDemo() {
  const [drawerHeight, setDrawerHeight] = createSignal(84)

  return (
    <Col class="gap-2.5">
      <Row class="items-center justify-between gap-2">
        <Text
          text={`Terminal height: ${Math.round(drawerHeight())}px (edge="end")`}
          class="text-xs font-mono tabular-nums text-muted-text"
        />
        <Button size="sm" variant="ghost" onPress={() => setDrawerHeight(84)}>Reset</Button>
      </Row>

      <Col height={220} align="stretch" class="rounded-xl overflow-hidden border border-border">
        <Col grow={1} class="p-3.5 gap-1.5 bg-surface">
          <Row class="items-center justify-between">
            <Text text="Canvas Preview" class="text-xs font-semibold text-text" />
            <Row class="h-5 px-2 items-center rounded-full bg-panel border border-border">
              <Text text="grow=1" class="text-xs font-medium leading-none text-text" />
            </Row>
          </Row>
          <Text text="Drag the horizontal seam upward to grow the bottom terminal drawer." class="text-xs text-muted-text" />
        </Col>

        <Resizer
          axis="vertical"
          edge="end"
          value={drawerHeight()}
          onChange={setDrawerHeight}
          min={52}
          max={150}
        />

        <Col height={drawerHeight()} class="p-3.5 gap-1 bg-panel">
          <Text text="Terminal Output" class="text-xs font-semibold text-muted-text" />
          <Text text="$ bun test — 413 pass, 0 fail" class="text-xs font-mono text-text" />
        </Col>
      </Col>
    </Col>
  )
}
