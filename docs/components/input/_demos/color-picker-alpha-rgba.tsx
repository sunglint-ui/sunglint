import { Col, createSignal } from "@sunglint/ui"
import { ColorPicker, Field } from "@sunglint/components"

export default function ColorPickerAlpha() {
  const [overlay, setOverlay] = createSignal("#6366f1cc")

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field
        label="Overlay Tint (RGBA)"
        description="showAlpha enables the checkerboard opacity slider and outputs 8-digit hex (#rrggbbaa)."
      >
        <ColorPicker
          width={180}
          showAlpha
          value={overlay()}
          onChange={setOverlay}
        />
      </Field>
    </Col>
  )
}
