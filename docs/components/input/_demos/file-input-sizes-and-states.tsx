import { Col, createSignal } from "@sunglint/ui"
import { Field, FileInput, type FileInputItem } from "@sunglint/components"

export default function FileInputStates() {
  const [sm, setSm] = createSignal<readonly FileInputItem[]>([{ name: "config.json", size: 1_840 }])
  const [md, setMd] = createSignal<readonly FileInputItem[]>([])
  const [lg, setLg] = createSignal<readonly FileInputItem[]>([{ name: "bundle.tar.gz", size: 3_420_000 }])

  return (
    <Col gap={12}>
      <Field label="Small">
        <FileInput size="sm" maxWidth={360} value={sm()} onChange={setSm} />
      </Field>
      <Field label="Medium">
        <FileInput size="md" maxWidth={360} value={md()} onChange={setMd} />
      </Field>
      <Field label="Large">
        <FileInput size="lg" maxWidth={360} value={lg()} onChange={setLg} />
      </Field>
      <Field label="Signed Certificate" required error="A .pem certificate is required.">
        <FileInput accept=".pem" maxWidth={360} value={[]} />
      </Field>
      <Field label="Disabled" disabled>
        <FileInput maxWidth={360} value={[{ name: "locked.pdf", size: 42_000 }]} />
      </Field>
    </Col>
  )
}
