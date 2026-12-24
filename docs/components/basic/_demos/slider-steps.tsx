import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Slider } from "@sunglint/components"

export default function SliderSteps() {
  const [quality, setQuality] = createSignal(75)
  const [scale, setScale] = createSignal(1.5)

  return (
    <Col class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Col class="gap-1.5">
        <Row class="items-center justify-between">
          <Text text="Export Quality (step 25)" class="text-sm font-medium text-text" />
          <Text text={`${quality()}%`} class="text-xs font-mono tabular-nums text-muted-text" />
        </Row>
        <Slider ariaLabel="Quality" min={0} max={100} step={25} showTicks value={quality()} onChange={setQuality} />
      </Col>
      <Col class="gap-1.5">
        <Row class="items-center justify-between">
          <Text text="Zoom Scale (step 0.25)" class="text-sm font-medium text-text" />
          <Text text={`${scale().toFixed(2)}×`} class="text-xs font-mono tabular-nums text-muted-text" />
        </Row>
        <Slider ariaLabel="Scale" min={0.5} max={2.5} step={0.25} showTicks value={scale()} onChange={setScale} />
      </Col>
    </Col>
  )
}
