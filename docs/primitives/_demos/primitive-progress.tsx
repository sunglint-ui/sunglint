import { Col, Rect, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Primitive } from "@sunglint/components"

export default function PrimitiveProgressDemo() {
  const [step, setStep] = createSignal(64)

  return (
    <Col gap={10} width={280}>
      <Row class="justify-between items-center">
        <Text text="Bundle Upload" accessibility={false} class="text-xs font-medium text-text" />
        <Text text={`${step()}%`} accessibility={false} class="text-xs font-mono text-muted-text" />
      </Row>

      <Primitive.Progress
        as={Row}
        value={step()}
        min={0}
        max={100}
        ariaLabel="Bundle upload progress"
        class="h-2.5 w-full rounded-full bg-s3 overflow-hidden"
      >
        {state => (
          <Rect
            width={`${Math.round(state.fraction * 100)}%`}
            height="100%"
            accessibility={false}
            class="rounded-full bg-accent transition-all duration-200"
          />
        )}
      </Primitive.Progress>

      <Row gap={6}>
        <Button size="sm" variant="outline" onPress={() => setStep(v => Math.max(0, v - 20))}>-20%</Button>
        <Button size="sm" variant="outline" onPress={() => setStep(v => Math.min(100, v + 20))}>+20%</Button>
      </Row>
    </Col>
  )
}
