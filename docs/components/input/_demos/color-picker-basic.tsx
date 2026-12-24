import { Col, Rect, Row, Text, createSignal, rawColor } from "@sunglint/ui"
import { ColorPicker, Field } from "@sunglint/components"

export default function ColorPickerBasic() {
  const [accent, setAccent] = createSignal("#3b82f6")

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field
        label="Accent Color"
        description="Click to open the GPU picker. Drag the 2D saturation-brightness plane, hue spectrum bar, or type a hex code."
      >
        <Row class="items-center gap-3">
          <ColorPicker width={160} value={accent()} onChange={setAccent} />
          <Row class="px-3 h-8 rounded-md items-center gap-2 border border-border bg-panel">
            <Rect width={12} height={12} style={{ fill: rawColor(accent() as `#${string}`), radius: 6 }} />
            <Text text={`Preview ${accent()}`} class="text-xs font-mono text-text" />
          </Row>
        </Row>
      </Field>
    </Col>
  )
}
