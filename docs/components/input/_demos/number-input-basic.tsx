import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Field, InputGroup, NumberInput } from "@sunglint/components"

export default function NumberInputBasic() {
  const [fps, setFps] = createSignal<number | undefined>(60)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field
        label="Target Frame Rate"
        description="Use Up/Down arrows, Shift+Arrow (×6), mouse wheel while focused, or stepper buttons."
      >
        <InputGroup width={160}>
          <NumberInput
            value={fps()}
            min={15}
            max={240}
            step={5}
            shiftStep={6}
            onChange={setFps}
          />
          <Text text="Hz" accessibility={false} class="text-xs text-muted-text" />
        </InputGroup>
      </Field>
      <Row class="items-center justify-between">
        <Text text="Committed value" class="text-xs text-muted-text" />
        <Text text={`${fps() ?? "—"} Hz`} class="text-xs font-mono tabular-nums text-text" />
      </Row>
    </Col>
  )
}
