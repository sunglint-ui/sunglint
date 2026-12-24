import { Col, createSignal } from "@sunglint/ui"
import { Field, FileInput, type FileInputItem, type FileInputRejected } from "@sunglint/components"

const INITIAL: readonly FileInputItem[] = [
  { name: "architecture-spec.pdf", size: 412_800, type: "application/pdf" },
  { name: "shader-pipeline.png", size: 128_400, type: "image/png" },
]

export default function FileInputDropzone() {
  const [files, setFiles] = createSignal<readonly FileInputItem[]>(INITIAL)
  const [error, setError] = createSignal<string | undefined>(undefined)

  const handleReject = (rejected: readonly FileInputRejected[]) => {
    const first = rejected[0]
    if (!first) return
    if (first.reason === "count") setError("Maximum of 4 attachments reached.")
    else if (first.reason === "size") setError(`${first.file.name} exceeds 5 MB.`)
    else setError(`${first.file.name} is not an allowed file type.`)
  }

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field
        label="Release Attachments"
        description="Click the dashed zone to add files, or remove individual items below."
        error={error()}
      >
        <FileInput
          variant="dropzone"
          multiple
          maxFiles={4}
          maxSize={5 * 1024 * 1024}
          accept=".pdf,.png,.jpg,.md"
          value={files()}
          onChange={next => { setFiles(next); setError(undefined) }}
          onReject={handleReject}
        />
      </Field>
    </Col>
  )
}
