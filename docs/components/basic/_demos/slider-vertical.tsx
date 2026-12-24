import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Slider } from "@sunglint/components"

export default function SliderVertical() {
  const [low, setLow] = createSignal(65)
  const [mid, setMid] = createSignal(50)
  const [high, setHigh] = createSignal(80)
  const [band, setBand] = createSignal<[number, number]>([25, 75])

  return (
    <Row class="p-4 gap-8 items-center justify-center rounded-xl bg-surface border border-border">
      <Col class="items-center gap-2">
        <Text text={`${low()}`} class="text-xs font-mono tabular-nums text-muted-text" />
        <Slider ariaLabel="Low" orientation="vertical" height={150} value={low()} onChange={setLow} />
        <Text text="Low" class="text-xs font-medium text-text" />
      </Col>
      <Col class="items-center gap-2">
        <Text text={`${mid()}`} class="text-xs font-mono tabular-nums text-muted-text" />
        <Slider ariaLabel="Mid" orientation="vertical" height={150} value={mid()} onChange={setMid} />
        <Text text="Mid" class="text-xs font-medium text-text" />
      </Col>
      <Col class="items-center gap-2">
        <Text text={`${high()}`} class="text-xs font-mono tabular-nums text-muted-text" />
        <Slider ariaLabel="High" orientation="vertical" height={150} value={high()} onChange={setHigh} />
        <Text text="High" class="text-xs font-medium text-text" />
      </Col>
      <Col class="items-center gap-2">
        <Text text={`${band()[0]}–${band()[1]}`} class="text-xs font-mono tabular-nums text-muted-text" />
        <Slider
          ariaLabel="Passband"
          orientation="vertical"
          height={150}
          step={5}
          minStepsBetweenThumbs={2}
          value={band()}
          onChange={setBand}
        />
        <Text text="Band" class="text-xs font-medium text-text" />
      </Col>
    </Row>
  )
}
