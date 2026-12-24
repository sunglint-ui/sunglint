import { Col, Rect, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive, createControlHandle } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

export default function PrimitiveLabelDemo() {
  const [agreed, setAgreed] = createSignal(false)
  const [runs, setRuns] = createSignal(0)
  const triggerRef = createControlHandle()

  return (
    <Col gap={12}>
      <Primitive.Label as={Row} text="Accept Terms" class="gap-2 items-center">
        <Primitive.Checkbox
          as={Rect}
          checked={agreed()}
          onChange={setAgreed}
          width={18}
          height={18}
          class={cn(
            "rounded-sm",
            agreed() ? "bg-accent border border-accent" : "bg-panel border border-border",
          )}
          draw={(canvas, { width, height }) => {
            if (agreed()) canvas.fillRect(4, 4, width - 8, height - 8, "onAccent", 2)
          }}
        />
        <Text text="Accept Terms (wrapping label)" accessibility={false} class="text-xs font-medium text-text" />
      </Primitive.Label>

      <Row gap={10} class="items-center">
        <Primitive.Label
          as={Text}
          text="Click separate label →"
          for={triggerRef}
          class="text-xs font-medium text-accent underline"
        />
        <Primitive.Button
          as={Row}
          controlRef={triggerRef}
          ariaLabel="Linked Action"
          onPress={() => setRuns(n => n + 1)}
          class="px-2.5 py-1 rounded-md bg-panel border border-border"
        >
          <Text text={`Runs: ${runs()}`} accessibility={false} class="text-xs font-mono text-text" />
        </Primitive.Button>
      </Row>
    </Col>
  )
}
