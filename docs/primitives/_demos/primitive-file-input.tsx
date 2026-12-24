import { Col, For, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive, formatFileSize, type FileInputItem } from "@sunglint/components"
import { cn } from "@sunglint/tailwind"

export default function PrimitiveFileInputDemo() {
  const [files, setFiles] = createSignal<readonly FileInputItem[]>([])

  return (
    <Col gap={8} width={300}>
      <Primitive.FileInput
        as={Col}
        multiple
        accept=".md,.json,.png"
        maxFiles={3}
        value={files()}
        onChange={setFiles}
        onPick={() => [
          { name: `release-${files().length + 1}.json`, size: 4_096, type: "application/json" },
        ]}
        ariaLabel="Upload release assets"
        class="p-3 gap-1 rounded-lg bg-surface border border-border hover:bg-s2"
      >
        {state => (
          <>
            <Text
              text={state.dragging ? "Drop files to attach" : "Click or drop .md / .json / .png"}
              accessibility={false}
              class={cn("text-xs font-medium", state.dragging ? "text-accent" : "text-text")}
            />
            <Text
              text={state.count === 0 ? "Up to 3 files" : `${state.count} file(s) attached`}
              accessibility={false}
              class="text-xs text-muted-text"
            />
          </>
        )}
      </Primitive.FileInput>

      <For each={files()}>
        {(file, index) => (
          <Row class="px-2.5 py-1.5 rounded-md bg-s2 justify-between items-center">
            <Text text={`${file.name} (${formatFileSize(file.size)})`} accessibility={false} class="text-xs text-text" />
            <Primitive.Button
              as={Row}
              ariaLabel={`Remove ${file.name}`}
              onPress={() => setFiles(prev => prev.filter((_, i) => i !== index()))}
              class="px-1.5 py-0.5 rounded hover:bg-s3"
            >
              <Text text="×" accessibility={false} class="text-xs text-muted-text" />
            </Primitive.Button>
          </Row>
        )}
      </For>
    </Col>
  )
}
