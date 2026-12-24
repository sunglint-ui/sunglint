import { Col, Row, Text, createSignal, type Alignment, type Justify } from "@sunglint/ui"
import { Button } from "@sunglint/components"

const JUSTIFY_OPTIONS: readonly Justify[] = ["start", "center", "end", "between", "evenly"]
const ALIGN_OPTIONS: readonly Alignment[] = ["start", "center", "end", "stretch"]

export default function RowPlayground() {
  const [justify, setJustify] = createSignal<Justify>("between")
  const [align, setAlign] = createSignal<Alignment>("center")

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

      <Row
        height={168}
        justify={justify()}
        align={align()}
        class="p-3 gap-2 rounded-xl bg-surface border border-border"
      >
        <Row class="px-3.5 py-2 rounded-lg bg-highlight border border-accent">
          <Text text="Alpha" class="text-xs font-semibold text-accent" />
        </Row>
        <Col class="px-3.5 py-2.5 gap-0.5 rounded-lg bg-panel border border-border">
          <Text text="Beta" class="text-xs font-semibold text-text" />
          <Text text="2 lines tall" class="text-xs text-muted-text" />
        </Col>
        <Row class="px-3.5 py-1.5 rounded-lg bg-panel border border-border">
          <Text text="Gamma" class="text-xs font-semibold text-text" />
        </Row>
      </Row>
    </Col>
  )
}
