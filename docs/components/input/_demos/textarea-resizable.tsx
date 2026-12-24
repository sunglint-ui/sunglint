import { Col, createSignal } from "@sunglint/ui"
import { Field, Textarea } from "@sunglint/components"

export default function TextareaResizable() {
  const [vertical, setVertical] = createSignal("Drag the bottom-right grip vertically to resize this field.\nThe container keeps steady headroom so resizing never jitters.")
  const [free, setFree] = createSignal("Drag the corner in both directions (width & height).")

  return (
    <Col minHeight={440} class="p-4 gap-4 rounded-xl bg-surface border border-border">
      <Field label="Vertical Resize" description='resize="vertical" (up to 6 rows).'>
        <Textarea
          rows={3}
          maxRows={6}
          resize="vertical"
          value={vertical()}
          onChange={setVertical}
        />
      </Field>
      <Field label="Both Axes Resize" description='resize="both" (width & height).'>
        <Textarea
          rows={3}
          maxRows={6}
          width={360}
          resize="both"
          value={free()}
          onChange={setFree}
        />
      </Field>
    </Col>
  )
}
