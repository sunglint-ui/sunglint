import { Col, createSignal } from "@sunglint/ui"
import { Field, Textarea } from "@sunglint/components"

const INITIAL = [
  "1. WebGPU & Metal batched SDF quad pipeline.",
  "2. Setup-once fine-grained reactive signal runtime.",
  "3. Deterministic two-pass layout engine (Row, Col, Layers, Grid).",
  "4. Anchored Overlay system with viewport auto-flip and out-paint.",
  "5. Native IME preedit composition and caret-anchored candidate windows.",
  "6. Drag-to-select, double/triple-click selection, and 64-step undo/redo.",
  "7. Integrated analytical GPU SDF vertical scrollbar with drag support.",
  "8. Zero DOM layout thrashing even while typing or scrolling at 120 Hz.",
].join("\n")

export default function TextareaScrollable() {
  const [log, setLog] = createSignal(INITIAL)

  return (
    <Col class="p-4 rounded-xl bg-surface border border-border">
      <Field label="Architecture Checklist">
        <Textarea
          rows={4}
          value={log()}
          onChange={setLog}
        />
      </Field>
    </Col>
  )
}
