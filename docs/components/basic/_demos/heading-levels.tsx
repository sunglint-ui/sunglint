import { Col } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"

export default function PrimitiveHeadingDemo() {
  return (
    <Col class="p-4 gap-2 rounded-xl bg-surface border border-border">
      <Primitive.Heading level={1} text="Heading 1 — Page Title" />
      <Primitive.Heading level={2} text="Heading 2 — Section" />
      <Primitive.Heading level={3} text="Heading 3 — Subsection" />
      <Primitive.Heading level={4} text="Heading 4 — Group" />
      <Primitive.Heading level={5} text="Heading 5 — Label" />
      <Primitive.Heading level={6} text="Heading 6 — Muted Eyebrow" />
    </Col>
  )
}
