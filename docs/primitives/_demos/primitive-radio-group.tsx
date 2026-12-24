import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

export default function PrimitiveRadioGroupDemo() {
  const [tier, setTier] = createSignal<"fast" | "balanced" | "quality">("fast")

  return (
    <Col gap={10}>
      <Primitive.RadioGroup as={Row} gap={8} value={tier()} onChange={setTier}>
        {(["fast", "balanced", "quality"] as const).map(opt => (
          <Primitive.Radio
            as={Row}
            value={opt}
            ariaLabel={opt}
            class={cn(
              "px-3 py-1.5 rounded-full",
              tier() === opt ? "bg-accent border border-accent" : "bg-panel border border-border",
            )}
          >
            {state => (
              <Text
                text={opt}
                accessibility={false}
                class={state.checked ? "text-xs font-medium text-on-accent" : "text-xs font-medium text-text"}
              />
            )}
          </Primitive.Radio>
        ))}
      </Primitive.RadioGroup>
      <Text text={`Selected tier: ${tier()} (try Arrow keys)`} class="text-xs font-mono text-muted-text" />
    </Col>
  )
}
