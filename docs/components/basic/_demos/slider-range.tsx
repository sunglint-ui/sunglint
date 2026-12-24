import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Slider } from "@sunglint/components"

export default function SliderRange() {
  const [price, setPrice] = createSignal<[number, number]>([200, 750])

  return (
    <Col class="p-4 gap-2 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between">
        <Text text="Price Range" class="text-sm font-medium text-text" />
        <Text
          text={`$${price()[0]} – $${price()[1]}`}
          class="text-xs font-mono tabular-nums text-muted-text"
        />
      </Row>
      <Slider
        ariaLabel="Price range"
        min={0}
        max={1000}
        step={25}
        minStepsBetweenThumbs={2}
        value={price()}
        onChange={setPrice}
      />
    </Col>
  )
}
