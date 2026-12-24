import { Col, Text, createSignal } from "@sunglint/ui"
import { Field, InputGroup, NumberInput } from "@sunglint/components"

export default function NumberInputPrecision() {
  const [opacity, setOpacity] = createSignal<number | undefined>(0.75)
  const [limit, setLimit] = createSignal<number | undefined>(undefined)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field
        label="Layer Opacity"
        description="Step 0.05 without floating-point drift; clamps to [0, 1] on Enter or blur."
      >
        <NumberInput
          width={160}
          value={opacity()}
          min={0}
          max={1}
          step={0.05}
          shiftStep={4}
          precision={2}
          onChange={setOpacity}
        />
      </Field>
      <Field
        label="Optional Rate Limit"
        description="Clear the input to leave unlimited (allowEmpty)."
      >
        <InputGroup width={180}>
          <NumberInput
            placeholder="Unlimited"
            min={1}
            max={10000}
            allowEmpty
            value={limit()}
            onChange={setLimit}
          />
          <Text text="req/s" accessibility={false} class="text-xs text-muted-text" />
        </InputGroup>
      </Field>
    </Col>
  )
}
