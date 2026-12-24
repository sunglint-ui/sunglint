import { For, Row, Text, createSignal } from "@sunglint/ui"
import { Primitive } from "@sunglint/components"

export default function PrimitiveInputTagDemo() {
  const [tags, setTags] = createSignal(["gpu", "webgpu"])
  const [draft, setDraft] = createSignal("")

  const addTag = (raw: string) => {
    const clean = raw.trim()
    if (clean && !tags().includes(clean)) setTags([...tags(), clean])
    setDraft("")
  }

  return (
    <Row class="p-2 gap-1.5 items-center rounded-lg bg-control border border-control-border">
      <For each={tags()}>
        {tag => (
          <Row class="px-2 py-0.5 gap-1.5 items-center rounded-md bg-panel border border-border">
            <Text text={tag} class="text-xs font-mono text-text" />
            <Primitive.Button
              as={Row}
              ariaLabel={`Remove ${tag}`}
              onPress={() => setTags(tags().filter(t => t !== tag))}
            >
              <Text text="×" accessibility={false} class="text-xs text-muted-text" />
            </Primitive.Button>
          </Row>
        )}
      </For>
      <Primitive.Input
        grow={1}
        minWidth={80}
        height={24}
        placeholder="Add tag + Enter..."
        value={draft()}
        onChange={setDraft}
        onSubmit={addTag}
      />
    </Row>
  )
}
