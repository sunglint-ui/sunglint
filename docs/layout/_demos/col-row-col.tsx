import { Col, Row, Text, createSignal, type Alignment, type Justify } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const JUSTIFY_OPTIONS: readonly Justify[] = ["start", "center", "end", "between", "evenly"]
const ALIGN_OPTIONS: readonly Alignment[] = ["start", "center", "end", "stretch"]

export default function ColPlayground() {
  const [justify, setJustify] = createSignal<Justify>("between")
  const [align, setAlign] = createSignal<Alignment>("start")

  return (
    <Col class="gap-3">
      <Col class="gap-1.5">
        <Row class="items-center gap-1.5">
          <Text text="justify:" class="w-20 text-xs font-mono text-muted-text" />
          {JUSTIFY_OPTIONS.map(opt => (
            <Button size="sm" variant={justify() === opt ? "default" : "outline"} onPress={() => setJustify(opt)}>{opt}</Button>
          ))}
        </Row>
        <Row class="items-center gap-1.5">
          <Text text="align:" class="w-20 text-xs font-mono text-muted-text" />
          {ALIGN_OPTIONS.map(opt => (
            <Button size="sm" variant={align() === opt ? "default" : "outline"} onPress={() => setAlign(opt)}>{opt}</Button>
          ))}
        </Row>
      </Col>

      <Col
        height={224}
        justify={justify()}
        align={align()}
        class="p-3 gap-2 rounded-xl bg-surface border border-border"
      >
        <Row class="px-3 py-1.5 rounded-lg bg-highlight border border-accent">
          <Text text="Short Item" class="text-xs font-semibold text-accent" />
        </Row>
        <Row class="px-3 py-1.5 rounded-lg bg-panel border border-border">
          <Text text="Medium Width Item (aligns horizontally)" class="text-xs font-medium text-text" />
        </Row>
        <Row class="px-3 py-1.5 rounded-lg bg-panel border border-border">
          <Text text="Footer Item" class="text-xs font-medium text-muted-text" />
        </Row>
      </Col>
    </Col>
  )
}
