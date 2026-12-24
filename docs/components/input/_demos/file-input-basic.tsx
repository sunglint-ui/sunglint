import { Col, Row, createSignal } from "@sunglint/ui"
import { Button, Field, FileInput, type FileInputItem, type FileInputRejected } from "@sunglint/components"

export default function FileInputBasic() {
  const [files, setFiles] = createSignal<readonly FileInputItem[]>([])
  const [error, setError] = createSignal<string | undefined>(undefined)

  const handleReject = (rejected: readonly FileInputRejected[]) => {
    const first = rejected[0]
    if (!first) return
    setError(first.reason === "size"
      ? `${first.file.name} exceeds the 2 MB limit.`
      : `${first.file.name} is not an accepted file type.`)
  }

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field
        label="Profile Avatar"
        description="Accepts PNG, JPG, or WebP up to 2 MB. Click to open the native file dialog."
        error={error()}
      >
        <FileInput
          accept="image/png,image/jpeg,.webp"
          maxSize={2 * 1024 * 1024}
          maxWidth={420}
          value={files()}
          onChange={next => { setFiles(next); setError(undefined) }}
          onReject={handleReject}
        />
      </Field>
      <Row class="items-center gap-2">
        <Button size="sm" variant="outline" onPress={() => {
            setError(undefined)
            setFiles([{ name: "avatar-retina.webp", size: 84_200, type: "image/webp" }])
          }}>Simulate Pick</Button>
        <Button size="sm" variant="ghost" disabled={files().length === 0} onPress={() => { setFiles([]); setError(undefined) }}>Clear</Button>
      </Row>
    </Col>
  )
}
