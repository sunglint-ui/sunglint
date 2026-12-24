import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Field, Select, type SelectOption } from "@sunglint/components"

const FRAMEWORKS: SelectOption[] = [
  { value: "sunglint", label: "Sunglint" },
  { value: "solid", label: "Solid" },
  { value: "svelte", label: "Svelte" },
  { value: "react", label: "React" },
  { value: "vue", label: "Vue" },
]

export default function SelectBasic() {
  const [framework, setFramework] = createSignal<string | undefined>("sunglint")

  return (
    <Col class="p-4 gap-3 rounded-xl bg-surface border border-border">
      <Field label="UI Framework">
        <Select
          placeholder="Choose a framework…"
          width={240}
          options={FRAMEWORKS}
          value={framework()}
          onChange={setFramework}
        />
      </Field>
      <Row class="items-center gap-1.5">
        <Text text="Selected:" class="text-xs text-muted-text" />
        <Text text={framework() ?? "none"} class="text-xs font-mono text-text" />
      </Row>
    </Col>
  )
}
