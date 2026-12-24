import { Row, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

export default function PrimitiveToggleDemo() {
  const [pinned, setPinned] = createSignal(false)
  const [muted, setMuted] = createSignal(true)

  return (
    <Row gap={8}>
      <Primitive.Toggle
        as={Row}
        ariaLabel="Pin Panel"
        pressed={pinned()}
        onChange={setPinned}
        class={cn(
          "px-3 py-1.5 rounded-md",
          pinned() ? "bg-selection border border-accent" : "bg-panel border border-border",
        )}
      >
        {state => (
          <Text text={state.pressed ? "Pinned" : "Pin"} accessibility={false} class="text-xs font-medium text-text" />
        )}
      </Primitive.Toggle>

      <Primitive.Toggle
        as={Row}
        ariaLabel="Mute Audio"
        pressed={muted()}
        onChange={setMuted}
        class={cn(
          "px-3 py-1.5 rounded-md",
          muted() ? "bg-accent border border-accent" : "bg-panel border border-border",
        )}
      >
        {state => (
          <Text
            text={state.pressed ? "Muted" : "Live"}
            accessibility={false}
            class={state.pressed ? "text-xs font-medium text-on-accent" : "text-xs font-medium text-text"}
          />
        )}
      </Primitive.Toggle>
    </Row>
  )
}
