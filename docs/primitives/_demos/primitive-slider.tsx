import { Col, Rect, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"

export default function PrimitiveSliderDemo() {
  const [gain, setGain] = createSignal(45)
  const [range, setRange] = createSignal<[number, number]>([20, 75])

  return (
    <Col gap={14}>
      <Col gap={4}>
        <Text text={`Single slider: ${gain()}%`} class="text-xs font-mono text-muted-text" />
        <Primitive.Slider
          as={Rect}
          ariaLabel="Custom bar slider"
          value={gain()}
          onChange={v => setGain(v as number)}
          inset={0}
          height={24}
          class="rounded-md bg-panel border border-border"
          draw={(canvas, { width, height }) => {
            const fillW = Math.max(0, width * (gain() / 100))
            if (fillW > 0) canvas.fillRect(0, 0, fillW, height, "accent", 4)
          }}
        />
      </Col>

      <Col gap={4}>
        <Text text={`Range slider: ${range()[0]} – ${range()[1]}`} class="text-xs font-mono text-muted-text" />
        <Primitive.Slider
          as={Rect}
          ariaLabel="Window range"
          thumbLabels={["Start", "End"]}
          value={range()}
          onChange={v => setRange(v as [number, number])}
          minStepsBetweenThumbs={5}
          inset={0}
          height={24}
          class="rounded-md bg-panel border border-border"
          draw={(canvas, { width, height }) => {
            const [a, b] = range()
            const x0 = width * (a / 100)
            const x1 = width * (b / 100)
            if (x1 > x0) canvas.fillRect(x0, 0, x1 - x0, height, "accent", 4)
          }}
        />
      </Col>
    </Col>
  )
}
