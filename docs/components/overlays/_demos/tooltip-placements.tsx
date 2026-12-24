import { Col, Row, Text } from "@sunglint/ui"
import { Button, Tooltip, type TooltipSide } from "@sunglint/components"

const SIDES: readonly TooltipSide[] = ["top", "bottom", "left", "right"]

export default function TooltipPlacementsDemo() {
  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Text text="Tooltips pass pointer events through and flip automatically near viewport edges:" class="text-xs text-muted-text" />
      <Row class="items-center gap-2">
        {SIDES.map(side => (
          <Tooltip content={`Anchored on ${side}`} side={side} delayMs={100}>
            <Button size="sm" variant="outline">{side}</Button>
          </Tooltip>
        ))}
      </Row>
    </Col>
  )
}
