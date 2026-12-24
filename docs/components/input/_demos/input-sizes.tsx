import { Col, createSignal } from "@sunglint/ui"
import { Input } from "@sunglint/components"

export default function InputSizes() {
  const [sm, setSm] = createSignal("Compact 28px")
  const [md, setMd] = createSignal("Default 32px")
  const [lg, setLg] = createSignal("Large 40px")

  return (
    <Col gap={10}>
      <Input ariaLabel="Small" size="sm" maxWidth={320} value={sm()} onChange={setSm} />
      <Input ariaLabel="Default" size="md" maxWidth={320} value={md()} onChange={setMd} />
      <Input ariaLabel="Large" size="lg" maxWidth={320} value={lg()} onChange={setLg} />
    </Col>
  )
}
