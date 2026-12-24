import { Col, Row } from "@sunglint/ui"
import { Kbd } from "@sunglint/components"

export default function KbdCompositionDemo() {
  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row class="items-center gap-3">
        <Row class="items-center gap-1.5">
          <Kbd>{"⌘"}</Kbd>
          <Kbd>{"⇧"}</Kbd>
          <Kbd class="bg-highlight border border-accent/45 text-accent">{"Enter"}</Kbd>
        </Row>
        <Kbd class="h-6 px-2.5 rounded-full bg-panel border border-border text-xs font-mono font-semibold text-text">
          {"Space"}
        </Kbd>
      </Row>
    </Col>
  )
}
