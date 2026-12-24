import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Slider } from "@sunglint/components"

export default function SliderBasic() {
  const [volume, setVolume] = createSignal(64)

  return (
    <Col class="p-4 gap-2 rounded-xl bg-surface border border-border">
      <Row class="items-center justify-between">
        <Text text="Volume" class="text-sm font-medium text-text" />
        <Text text={`${volume()}%`} class="text-xs font-mono tabular-nums text-muted-text" />
      </Row>
      <Slider ariaLabel="Volume" value={volume()} onChange={setVolume} />
    </Col>
  )
}
