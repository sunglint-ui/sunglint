import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Field, InputGroup, NumberInput } from "@sunglint/components"

export default function NumberInputSteppers() {
  const [price, setPrice] = createSignal<number | undefined>(29.99)
  const [seats, setSeats] = createSignal<number | undefined>(5)
  const [widthPx, setWidthPx] = createSignal<number | undefined>(1280)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Row gap={12} align="start">
        <Field label="Monthly Price" width={160}>
          <InputGroup>
            <Text text="$" accessibility={false} class="text-sm text-muted-text" />
            <NumberInput
              precision={2}
              step={1}
              min={0}
              value={price()}
              onChange={setPrice}
            />
          </InputGroup>
        </Field>
        <Field label="Team Seats" width={140}>
          <NumberInput
            stepper="split"
            min={1}
            max={50}
            value={seats()}
            onChange={setSeats}
          />
        </Field>
        <Field label="Canvas Width" width={150}>
          <InputGroup>
            <NumberInput
              min={320}
              max={4096}
              step={16}
              value={widthPx()}
              onChange={setWidthPx}
            />
            <Text text="px" accessibility={false} class="text-xs text-muted-text" />
          </InputGroup>
        </Field>
      </Row>
    </Col>
  )
}
