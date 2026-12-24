import { Col, Row, Spacer, Text } from "@sunglint/ui"
import { Button } from "@sunglint/components"
import { Window, WindowControlsSpace, WindowDragRegion, WindowTitleBar } from "@sunglint/native/app"

export function FramelessWindow() {
  return (
    <Window id="main" title="Studio" size={{ width: 1080, height: 720 }} frameless backgroundMaterial="sidebar">
      <Col width="100%" height="100%">
        <WindowTitleBar>
          <Row width="100%" height="100%" class="px-3 items-center gap-2">
            <WindowControlsSpace side="left" />
            <Text text="Sunglint Studio" class="text-xs font-semibold text-text" />
            <WindowDragRegion grow={1} />
            <Spacer />
            <Button size="sm" variant="ghost">Share</Button>
            <WindowControlsSpace side="right" />
          </Row>
        </WindowTitleBar>
        <Col grow={1} class="p-6 bg-background">
          <Text text="Full-bleed native GPU canvas" class="text-sm text-muted-text" />
        </Col>
      </Col>
    </Window>
  )
}
