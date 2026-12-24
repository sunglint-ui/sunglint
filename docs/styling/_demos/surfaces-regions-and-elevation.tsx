import { Col, Row, Text } from "@sunglint/ui"

export default function RegionsAndElevationDemo() {
  return (
    <Col class="gap-3">
      <Row class="h-[120px] items-stretch rounded-xl border border-border" clip>
        <Col class="region-aux w-[112px] p-3 border-r border-border">
          <Text text="region-aux" class="text-xs font-mono text-muted-text" />
        </Col>
        <Col class="region-focal flex-1 p-3">
          <Text text="region-focal" class="text-xs font-mono text-text" />
        </Col>
        <Col class="region-dock w-[112px] p-3 border-l border-border">
          <Text text="region-dock" class="text-xs font-mono text-muted-text" />
        </Col>
      </Row>
      <Row class="gap-3 flex-wrap">
        <Col class="surface-recessed w-[136px] h-16 p-3 justify-center">
          <Text text="surface-recessed" class="text-xs font-mono text-text" />
        </Col>
        <Col class="surface-card w-[136px] h-16 p-3 justify-center">
          <Text text="surface-card" class="text-xs font-mono text-text" />
        </Col>
        <Col class="surface-raised w-[136px] h-16 p-3 justify-center">
          <Text text="surface-raised" class="text-xs font-mono text-text" />
        </Col>
        <Col class="surface-floating w-[136px] h-16 p-3 justify-center">
          <Text text="surface-floating" class="text-xs font-mono text-text" />
        </Col>
      </Row>
    </Col>
  )
}
