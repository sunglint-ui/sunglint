import { Col, Text } from "@sunglint/ui"
import { mountWidget } from "@sunglint/web"

function InteractiveWidget() {
  return (
    <Col class="p-4 bg-surface rounded-xl border border-border">
      <Text text="Embedded Auto-Height Widget" class="text-sm font-medium text-text" />
    </Col>
  )
}

export async function mountEmbeddedWidget(canvas: HTMLCanvasElement) {
  return mountWidget(canvas, () => <InteractiveWidget />, {
    autoHeight: { minHeight: 160, maxHeight: 520 },
    sharedDevice: true,
    overlayOutpaint: true,
    suspendWhenHidden: true,
  })
}
