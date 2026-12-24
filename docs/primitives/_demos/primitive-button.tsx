import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"

export default function PrimitiveButtonDemo() {
  const [clicks, setClicks] = createSignal(0)
  const [holds, setHolds] = createSignal(0)

  return (
    <Col gap={10}>
      <Row gap={8}>
        <Primitive.Button
          as={Row}
          ariaLabel="Run Action"
          onPress={() => setClicks(c => c + 1)}
          class="px-3 py-1.5 rounded-md bg-accent hover:opacity-90 active:scale-95 transition-all"
        >
          <Text text={`Action (${clicks()})`} accessibility={false} class="text-xs font-medium text-on-accent" />
        </Primitive.Button>

        <Primitive.Button
          as={Col}
          ariaLabel="Hold to Arm"
          holdThresholdMs={360}
          suppressPressOnLongPress
          onLongPress={() => setHolds(h => h + 1)}
          class="px-3 py-1.5 rounded-md bg-panel border border-border active:scale-95 transition-all"
        >
          {state => (
            <Text
              text={state.longPressed ? "Armed!" : `Hold (${holds()})`}
              accessibility={false}
              class="text-xs font-medium text-text"
            />
          )}
        </Primitive.Button>

        <Primitive.Button
          as={Row}
          ariaLabel="Disabled Action"
          disabled
          class="px-3 py-1.5 rounded-md bg-panel border border-border disabled:opacity-50"
        >
          <Text text="Disabled" accessibility={false} class="text-xs font-medium text-disabled-text" />
        </Primitive.Button>
      </Row>
    </Col>
  )
}
