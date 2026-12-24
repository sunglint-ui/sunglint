import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button, Field, Textarea } from "@sunglint/components"

export default function TextareaBasic() {
  const [note, setNote] = createSignal("Built with Setup-once TSX and analytical GPU SDF primitives.\nPress Cmd/Ctrl+Enter to submit.")
  const [saved, setSaved] = createSignal(0)

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field
        label="Release Notes"
        hint={`${note().length} / 240`}
        description="Press Cmd/Ctrl+Enter to save."
      >
        <Textarea
          placeholder="Describe what changed in this build…"
          rows={4}
          maxLength={240}
          value={note()}
          onChange={setNote}
          onSubmit={() => setSaved(n => n + 1)}
        />
      </Field>
      <Row class="items-center justify-between">
        <Text text={`Saved count: ${saved()}`} class="text-xs font-mono tabular-nums text-muted-text" />
        <Button size="sm" onPress={() => setSaved(n => n + 1)}>Save Notes</Button>
      </Row>
    </Col>
  )
}
