import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

export default function PrimitiveToggleChipDemo() {
  const [pinned, setPinned] = createSignal(false)

  return (
    <Col gap={8} class="items-start">
      <Primitive.Toggle
        as={Row}
        ariaLabel="Pin panel"
        pressed={pinned()}
        onChange={setPinned}
        class={cn(
          "px-3 py-1.5 gap-2 items-center rounded-full border focus-visible:ring-2 focus-visible:ring-focus-ring",
          pinned() ? "bg-accent border-accent hover:bg-accent-hover" : "bg-control border-control-border hover:border-muted-text",
        )}
      >
        {state => (
          <Text
            text={state.pressed ? "Pinned" : "Pin panel"}
            accessibility={false}
            class={state.pressed ? "text-xs font-medium text-on-accent" : "text-xs font-medium text-text"}
          />
        )}
      </Primitive.Toggle>
    </Col>
  )
}
