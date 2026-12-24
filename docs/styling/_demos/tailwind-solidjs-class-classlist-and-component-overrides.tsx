import { Col, Row, Text, createSignal } from "@sunglint/ui"
import { Button } from "@sunglint/components"

export default function SolidClassDemo() {
  const [selected, setSelected] = createSignal(true)

  return (
    <Col class="surface-card rounded-2xl p-4 gap-3 shadow-md">
      <Col class="gap-1">
        <Row class="items-center justify-between gap-2">
          <Text text="SolidJS class & Headless Overrides" class="text-sm font-semibold text-text" />
          <Button variant="unstyled" class="px-3 h-7 rounded-full text-xs font-medium transition-all duration-150 active:scale-95" classList={{
              "bg-accent text-on-accent": selected(),
              "bg-panel border border-border text-muted-text hover:bg-surface": !selected(),
            }} onPress={() => setSelected(v => !v)}>{selected() ? "Active" : "Inactive"}</Button>
        </Row>
        <Text
          text="Standard SolidJS class and classList work directly on host views and built-in components with zero runtime CSS parsing."
          class="text-xs text-muted-text"
        />
      </Col>
      <Row class="gap-2 flex-wrap">
        <Button class="rounded-full px-5" onPress={() => setSelected(v => !v)}>Rounded Pill</Button>
        <Button variant="outline" class="rounded-xl border border-accent/50 text-xs font-mono text-accent px-4" onPress={() => setSelected(v => !v)}>Custom Mono</Button>
      </Row>
    </Col>
  )
}
